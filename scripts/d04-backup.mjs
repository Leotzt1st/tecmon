import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { verifyArchive, writeArchive } from "./d04-backup-stream.mjs";
import {
  clientOptions,
  databaseRunning,
  migrate,
  openDatabase,
  pgProcess,
  postgresEnvironment,
  setRestorePending,
  stopDatabase,
} from "./d04-db.mjs";

const safe = /^tecmon-backup-\d{8}T\d{9}Z-[a-f0-9]{8}\.enc$/;
const backupRoot = (purpose) =>
  resolve(".local/d04/private", "backups-" + purpose);

async function query(config, role, sql) {
  const conn = new pg.Client(clientOptions(config, role));
  await conn.connect();
  try {
    return await conn.query(sql);
  } finally {
    await conn.end();
  }
}

async function runPostgres(command, args, config, role, signal, stream) {
  const child = pgProcess(command, args, {
    env: postgresEnvironment(config, role),
    stdio:
      command === "pg_dump"
        ? ["ignore", "pipe", "ignore"]
        : ["pipe", "ignore", "ignore"],
    signal,
  });
  const exited = once(child, "close").then(([code]) => {
    assert.equal(code, 0, command + " não concluiu.");
  });
  const transferred = stream(child);
  try {
    const [, result] = await Promise.all([exited, transferred]);
    return result;
  } catch (error) {
    child.kill();
    await Promise.allSettled([exited, transferred]);
    throw error;
  }
}

function candidates(dir) {
  if (!existsSync(dir)) return [];
  const root = lstatSync(dir);
  assert.ok(root.isDirectory() && !root.isSymbolicLink());
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && safe.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
}

async function rotate(dir, key) {
  const verified = [];
  for (const name of candidates(dir)) {
    const file = resolve(dir, name);
    try {
      const { metadata } = await verifyArchive(file, key);
      verified.push({ file, stamp: new Date(metadata.createdAt) });
    } catch {
      // Invalid or concurrent removals never count toward retention.
    }
  }
  verified.sort((a, b) => b.stamp - a.stamp || b.file.localeCompare(a.file));
  const days = new Set(),
    weeks = new Set();
  const stale = [];
  let oldestDailyWeek = Infinity;
  for (const { file, stamp } of verified) {
    const day = stamp.toISOString().slice(0, 10);
    const week = Math.floor((stamp.getTime() + 3 * 86400000) / 604800000); // UTC, segunda-feira
    if (days.has(day)) stale.push(file);
    else if (days.size < 7) {
      days.add(day);
      oldestDailyWeek = week;
    } else if (weeks.size < 4 && week < oldestDailyWeek && !weeks.has(week))
      weeks.add(week);
    else stale.push(file);
  }
  let removed = 0;
  let rotationErrors = 0;
  for (const file of stale) {
    try {
      if (lstatSync(file).isFile()) {
        unlinkSync(file);
        removed++;
      }
    } catch (error) {
      if (error.code !== "ENOENT") rotationErrors++;
    }
  }
  return { daily: days.size, weekly: weeks.size, removed, rotationErrors };
}

export async function backup(config, purpose, { now = Date.now, signal } = {}) {
  assert.equal(config.database, "tecmon_d04_" + purpose);
  const dir = backupRoot(purpose);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  candidates(dir);
  const start = performance.now();
  const schema = (
    await query(
      config,
      "backup",
      "SELECT version, checksum FROM tecmon.schema_migrations ORDER BY version",
    )
  ).rows;
  const createdAt = new Date(now()).toISOString();
  const stamp = createdAt.replace(/[-:.]/g, "");
  const name =
    "tecmon-backup-" + stamp + "-" + randomBytes(4).toString("hex") + ".enc";
  assert.match(name, safe);
  const final = resolve(dir, name);
  const part = final + ".part";
  const timeout = AbortSignal.timeout(180000);
  const cancel = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let verified;
  try {
    await runPostgres(
      "pg_dump",
      ["-w", "-Fc", "--schema=tecmon"],
      config,
      "backup",
      cancel,
      (child) =>
        writeArchive(
          child.stdout,
          part,
          config.backupKey,
          { createdAt, schema },
          cancel,
        ),
    );
    verified = await verifyArchive(part, config.backupKey, undefined, cancel);
    cancel.throwIfAborted();
    renameSync(part, final);
  } finally {
    if (existsSync(part)) unlinkSync(part);
  }
  const rotation = await rotate(dir, config.backupKey);
  return {
    name,
    final,
    durationMs: performance.now() - start,
    protectedBytes: verified.protectedBytes,
    plaintextDigest: verified.sha256,
    version: verified.version,
    rotation,
    schema,
  };
}

export async function restoreToFreshDatabase(file, key) {
  const start = performance.now();
  const signal = AbortSignal.timeout(180000);
  const { metadata, sha256, version } = await verifyArchive(
    file,
    key,
    undefined,
    signal,
  );
  assert.ok(Array.isArray(metadata.schema) && metadata.schema.length > 0);
  const purpose = "restore_" + randomBytes(8).toString("hex");
  const config = await openDatabase(purpose, { apply: false });
  try {
    setRestorePending(purpose, true);
    const empty = await query(
      config,
      "migrate",
      "SELECT to_regnamespace('tecmon') IS NULL AS empty",
    );
    assert.equal(empty.rows[0].empty, true, "Restauração exige destino novo.");
    const restored = await runPostgres(
      "pg_restore",
      [
        "-w",
        "--single-transaction",
        "--exit-on-error",
        "--no-owner",
        "-d",
        config.database,
      ],
      config,
      "migrate",
      signal,
      (child) => verifyArchive(file, key, child.stdin, signal),
    );
    assert.equal(restored.sha256, sha256, "O backup mudou entre as leituras.");
    assert.deepEqual(restored.metadata, metadata);
    const schema = await migrate(config);
    assert.deepEqual(
      schema.map(({ version, checksum }) => ({ version, checksum })),
      metadata.schema,
    );
    await query(
      config,
      "migrate",
      "BEGIN; DELETE FROM tecmon.auth_sessions; UPDATE tecmon.character_state SET control_id = NULL; COMMIT",
    );
    setRestorePending(purpose, false);
    return { config, purpose, version, durationMs: performance.now() - start };
  } catch (error) {
    stopDatabase(purpose);
    throw error;
  }
}

export function scheduleBackups(config, purpose, complete) {
  let running = Promise.resolve();
  const check = () => {
    running = running
      .then(async () => {
        const dir = backupRoot(purpose);
        for (const name of candidates(dir)) {
          try {
            const { metadata } = await verifyArchive(
              resolve(dir, name),
              config.backupKey,
            );
            if (Date.now() - Date.parse(metadata.createdAt) < 86400000) return;
            break;
          } catch {
            // An invalid recent archive cannot suppress a valid backup.
          }
        }
        await backup(config, purpose);
        complete(true);
      })
      .catch(() => complete(false));
  };
  check();
  const timer = setInterval(check, 15 * 60000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await running;
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [command, purpose = "dev", name] = process.argv.slice(2);
  let startedHere = false;
  try {
    if (
      command !== "backup" &&
      command !== "migrate" &&
      !(
        command === "restore" &&
        name &&
        basename(name) === name &&
        safe.test(name)
      )
    )
      throw Error("Use backup dev, migrate dev ou restore dev nome.enc.");
    startedHere = !databaseRunning(purpose);
    const source = await openDatabase(purpose);
    if (command === "backup") {
      const result = await backup(source, purpose);
      console.log(
        JSON.stringify({
          backup: result.name,
          bytes: result.protectedBytes,
          durationMs: result.durationMs,
        }),
      );
    } else if (command === "migrate") {
      const snapshot = await backup(source, purpose);
      console.log(
        JSON.stringify({
          previousBackup: snapshot.name,
          migrations: await migrate(source),
        }),
      );
    } else if (
      command === "restore" &&
      name &&
      basename(name) === name &&
      safe.test(name)
    ) {
      const result = await restoreToFreshDatabase(
        resolve(backupRoot(purpose), name),
        source.backupKey,
      );
      stopDatabase(result.purpose);
      console.log(
        JSON.stringify({
          restored: result.purpose,
          isolated: true,
          durationMs: result.durationMs,
        }),
      );
    } else throw Error("Use backup dev, migrate dev ou restore dev nome.enc.");
  } catch {
    console.error("Operação de backup/restauração D04 não concluída.");
    process.exitCode = 1;
  } finally {
    if (startedHere) stopDatabase(purpose);
  }
}
