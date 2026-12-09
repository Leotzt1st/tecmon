import assert from "node:assert/strict";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import {
  clientOptions,
  databaseRunning,
  migrate,
  openDatabase,
  pgCommand,
  postgresEnvironment,
  stopDatabase,
} from "./d04-db.mjs";

const prefix = Buffer.from("TECMON-D04-A256GCM-1\0");
const maxDump = 32 * 1024 * 1024;
const safe = /^tecmon-backup-\d{8}T\d{9}Z-[a-f0-9]{8}\.enc$/;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const backupRoot = (purpose) =>
  resolve(".local/d04/private", "backups-" + purpose);
const keyBytes = (key) => {
  assert.match(key, /^[a-f0-9]{64}$/);
  return Buffer.from(key, "hex");
};

function seal(bytes, key, metadata) {
  const header = Buffer.from(JSON.stringify(metadata));
  const length = Buffer.alloc(2);
  length.writeUInt16BE(header.length);
  const nonce = randomBytes(12);
  const aad = Buffer.concat([prefix, length, header, nonce]);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(key), nonce, {
    authTagLength: 16,
  });
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([aad, encrypted, cipher.getAuthTag()]);
}

export function unseal(file, key) {
  assert.ok(
    file.length <= maxDump + 4096 &&
      file.subarray(0, prefix.length).equals(prefix),
    "Formato de backup inválido.",
  );
  const len = file.readUInt16BE(prefix.length);
  assert.ok(len > 0 && len <= 2048);
  const begin = prefix.length + 2;
  const end = begin + len;
  assert.ok(end + 12 + 16 < file.length, "Arquivo de backup incompleto.");
  const nonce = file.subarray(end, end + 12);
  const decipher = createDecipheriv("aes-256-gcm", keyBytes(key), nonce, {
    authTagLength: 16,
  });
  decipher.setAAD(file.subarray(0, end + 12));
  decipher.setAuthTag(file.subarray(-16));
  const dump = Buffer.concat([
    decipher.update(file.subarray(end + 12, -16)),
    decipher.final(),
  ]);
  return {
    metadata: JSON.parse(file.subarray(begin, end).toString("utf8")),
    dump,
  };
}

async function query(config, role, sql) {
  const conn = new pg.Client(clientOptions(config, role));
  await conn.connect();
  try {
    return await conn.query(sql);
  } finally {
    await conn.end();
  }
}

function rotate(dir, key) {
  const files = readdirSync(dir, { withFileTypes: true }).filter(
    (entry) => entry.isFile() && safe.test(entry.name),
  );
  const days = new Set(),
    weeks = new Set();
  let verified = 0;
  for (const entry of files.sort((a, b) => b.name.localeCompare(a.name))) {
    const file = resolve(dir, entry.name);
    let stamp;
    try {
      stamp = new Date(unseal(readFileSync(file), key).metadata.createdAt);
      if (!Number.isFinite(stamp.getTime())) continue;
    } catch {
      continue;
    }
    verified++;
    const day = stamp.toISOString().slice(0, 10);
    const week = Math.floor((stamp.getTime() + 3 * 86400000) / 604800000);
    if (days.size < 7 && !days.has(day)) days.add(day);
    else if (weeks.size < 4 && !weeks.has(week)) weeks.add(week);
    else if (verified > 1) unlinkSync(file);
  }
}

export async function backup(config, purpose) {
  assert.equal(config.database, "tecmon_d04_" + purpose);
  const dir = backupRoot(purpose);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const start = performance.now();
  const schema = (
    await query(
      config,
      "backup",
      "SELECT version, checksum FROM tecmon.schema_migrations ORDER BY version",
    )
  ).rows;
  const dump = pgCommand("pg_dump", ["-w", "-Fc", "--schema=tecmon"], {
    env: postgresEnvironment(config, "backup"),
    maxBuffer: maxDump,
  });
  const createdAt = new Date().toISOString();
  const metadata = { createdAt, schema, sha256: hash(dump) };
  const protectedDump = seal(dump, config.backupKey, metadata);
  const restored = unseal(protectedDump, config.backupKey);
  assert.equal(hash(restored.dump), metadata.sha256);
  pgCommand("pg_restore", ["--list"], { input: restored.dump });
  const stamp = createdAt.replace(/[-:.]/g, "");
  const name =
    "tecmon-backup-" + stamp + "-" + randomBytes(4).toString("hex") + ".enc";
  assert.match(name, safe);
  const final = resolve(dir, name);
  const part = final + ".part";
  try {
    writeFileSync(part, protectedDump, { mode: 0o600, flag: "wx" });
    renameSync(part, final);
  } finally {
    if (existsSync(part)) unlinkSync(part);
  }
  rotate(dir, config.backupKey);
  return {
    name,
    final,
    durationMs: performance.now() - start,
    protectedBytes: protectedDump.length,
    plaintextDigest: metadata.sha256,
    schema,
  };
}

export async function restoreToFreshDatabase(file, key) {
  const start = performance.now();
  const { dump, metadata } = unseal(readFileSync(file), key);
  assert.equal(hash(dump), metadata.sha256);
  assert.ok(Array.isArray(metadata.schema) && metadata.schema.length > 0);
  pgCommand("pg_restore", ["--list"], { input: dump });
  const purpose = "restore_" + randomBytes(8).toString("hex");
  const config = await openDatabase(purpose, { apply: false });
  try {
    const empty = await query(
      config,
      "migrate",
      "SELECT to_regnamespace('tecmon') IS NULL AS empty",
    );
    assert.equal(empty.rows[0].empty, true, "Restauração exige destino novo.");
    pgCommand(
      "pg_restore",
      [
        "-w",
        "--single-transaction",
        "--exit-on-error",
        "--no-owner",
        "-d",
        config.database,
      ],
      {
        env: postgresEnvironment(config, "migrate"),
        input: dump,
      },
    );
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
    return { config, purpose, durationMs: performance.now() - start };
  } catch (error) {
    stopDatabase(purpose);
    throw error;
  }
}

export function scheduleBackups(config, purpose, complete) {
  let running = Promise.resolve();
  const check = () => {
    const dir = backupRoot(purpose);
    if (existsSync(dir)) {
      const latest = readdirSync(dir)
        .filter((item) => safe.test(item))
        .sort()
        .at(-1);
      if (latest) {
        try {
          const { metadata } = unseal(
            readFileSync(resolve(dir, latest)),
            config.backupKey,
          );
          if (Date.now() - Date.parse(metadata.createdAt) < 86400000) return;
        } catch {
          /* Create a fresh authenticated backup if validation fails. */
        }
      }
    }
    running = running
      .then(() => backup(config, purpose))
      .then(
        () => complete(true),
        () => complete(false),
      );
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
