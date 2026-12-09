import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";

const root = resolve(".local/d04/private");
const migrations = resolve("migrations/d04");
const pgBin = resolve(process.env.TECMON_PG_BIN ?? ".local/pgsql/bin");
const ownerRole = "tecmon_d04_migrate";
const runtimeRole = "tecmon_d04_runtime";
const backupRole = "tecmon_d04_backup";
const bootstrapRole = "tecmon_d04_bootstrap";
const loopback = "127.0.0.1";
const secret = () => randomBytes(32).toString("hex");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const validPurpose = /^[a-z][a-z0-9_]{1,24}$/;

function prefixPrivate() {
  if (existsSync(root)) return;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") {
    const account = execFileSync("whoami.exe", [], {
      encoding: "utf8",
      windowsHide: true,
    }).trim();
    execFileSync(
      "icacls.exe",
      [
        root,
        "/inheritance:r",
        "/grant:r",
        account + ":(OI)(CI)F",
        "*S-1-5-18:(OI)(CI)F",
      ],
      { stdio: "ignore", windowsHide: true },
    );
  }
}
function pgExecutable(command) {
  assert.ok(["pg_ctl", "initdb", "pg_dump", "pg_restore"].includes(command));
  return resolve(pgBin, command + (process.platform === "win32" ? ".exe" : ""));
}

export function pgProcess(command, args, options) {
  return spawn(pgExecutable(command), args, { windowsHide: true, ...options });
}

export function pgCommand(command, args, options = {}) {
  try {
    return execFileSync(pgExecutable(command), args, {
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
      timeout: command === "initdb" || command === "pg_ctl" ? 120000 : 45000,
      stdio: ["pipe", "pipe", "pipe"],
      ...options,
    });
  } catch {
    throw Error(
      "Falha na ferramenta PostgreSQL " +
        command +
        ". Consulte o log privado do cluster.",
    );
  }
}
function clusterPaths(purpose) {
  assert.ok(validPurpose.test(purpose), "Finalidade de cluster inválida.");
  const dir = resolve(root, "db-" + purpose);
  return {
    dir,
    data: resolve(dir, "data"),
    log: resolve(dir, "postgres.log"),
    configFile: resolve(dir, "connection.json"),
  };
}
async function freePort() {
  const listener = createServer();
  try {
    await new Promise((done, fail) => {
      listener.once("error", fail);
      listener.listen(0, loopback, done);
    });
    return listener.address().port;
  } finally {
    await new Promise((done) => listener.close(done));
  }
}
export function clientOptions(config, role = "runtime") {
  const users = {
    runtime: runtimeRole,
    backup: backupRole,
    migrate: ownerRole,
    bootstrap: bootstrapRole,
  };
  return {
    host: loopback,
    port: config.port,
    database: config.database,
    user: users[role],
    password: config[role],
    ssl: false,
    connectionTimeoutMillis: 5000,
  };
}
export function runtimeEnvironment(config) {
  return {
    TECMON_DB_PORT: String(config.port),
    TECMON_DB_NAME: config.database,
    TECMON_DB_PASSWORD: config.runtime,
  };
}
export function postgresEnvironment(config, role) {
  const options = clientOptions(config, role);
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)),
  );
  return {
    ...clean,
    PGHOST: options.host,
    PGPORT: String(options.port),
    PGDATABASE: options.database,
    PGUSER: options.user,
    PGPASSWORD: options.password,
    PGSSLMODE: "disable",
    PGCONNECT_TIMEOUT: "5",
  };
}
async function withClient(options, fn) {
  const conn = new pg.Client(options);
  await conn.connect();
  try {
    return await fn(conn);
  } finally {
    await conn.end();
  }
}

export async function migrate(config, directory = migrations) {
  const names = readdirSync(directory)
    .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  assert.ok(
    names.length &&
      new Set(names.map((n) => n.slice(0, 3))).size === names.length,
    "Ordem de migrações inválida.",
  );
  return withClient(clientOptions(config, "migrate"), async (conn) => {
    await conn.query("BEGIN");
    try {
      await conn.query("SELECT pg_advisory_xact_lock(763041002)");
      await conn.query(
        "CREATE SCHEMA IF NOT EXISTS tecmon; CREATE TABLE IF NOT EXISTS tecmon.schema_migrations (version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp())",
      );
      const existing = new Map(
        (
          await conn.query(
            "SELECT version, checksum FROM tecmon.schema_migrations",
          )
        ).rows.map((row) => [row.version, row.checksum]),
      );
      const report = [];
      for (const name of names) {
        const bytes = readFileSync(resolve(directory, name));
        const version = name.slice(0, -4);
        const checksum = hash(bytes);
        if (existing.has(version)) {
          if (existing.get(version) !== checksum)
            throw Error("Checksum de migração divergente: " + version);
        } else {
          if ([...existing.keys()].some((recorded) => recorded > version))
            throw Error(
              "Migração ausente antes de versão aplicada: " + version,
            );
          await conn.query(bytes.toString("utf8"));
          await conn.query(
            "INSERT INTO tecmon.schema_migrations(version, checksum) VALUES ($1, $2)",
            [version, checksum],
          );
        }
        report.push({
          version,
          checksum,
          newlyApplied: !existing.has(version),
        });
      }
      if (
        [...existing.keys()].some(
          (version) => !names.includes(version + ".sql"),
        )
      )
        throw Error("Schema contém migração fora do conjunto autorizado.");
      await conn.query("COMMIT");
      return report;
    } catch (error) {
      await conn.query("ROLLBACK");
      throw error;
    }
  });
}

function start(config, paths) {
  if (existsSync(resolve(paths.data, "postmaster.pid"))) {
    pgCommand("pg_ctl", ["status", "-D", paths.data]);
    return;
  }
  const args =
    "-h " +
    loopback +
    " -p " +
    config.port +
    " -c max_connections=20 -c shared_buffers=32MB -c log_min_error_statement=panic";
  pgCommand(
    "pg_ctl",
    ["start", "-w", "-t", "75", "-D", paths.data, "-l", paths.log, "-o", args],
    { stdio: "ignore" },
  );
}

export async function openDatabase(purpose, { apply = true } = {}) {
  prefixPrivate();
  const paths = clusterPaths(purpose);
  assert.ok(
    !existsSync(resolve(paths.dir, "restore.pending")),
    "Restauração incompleta.",
  );
  if (existsSync(paths.configFile)) {
    const config = JSON.parse(readFileSync(paths.configFile, "utf8"));
    assert.equal(config.database, "tecmon_d04_" + purpose);
    start(config, paths);
    return config;
  }
  if (existsSync(paths.dir))
    throw Error("Cluster incompleto preservado. Use outra finalidade isolada.");
  mkdirSync(paths.dir, { mode: 0o700 });
  const config = {
    port: await freePort(),
    database: "tecmon_d04_" + purpose,
    bootstrap: secret(),
    runtime: secret(),
    backup: secret(),
    migrate: secret(),
    backupKey: secret(),
  };
  const passwordFile = resolve(paths.dir, "init-pw");
  writeFileSync(passwordFile, config.bootstrap, { mode: 0o600, flag: "wx" });
  try {
    pgCommand("initdb", [
      "-D",
      paths.data,
      "-U",
      bootstrapRole,
      "--encoding=UTF8",
      "--no-locale",
      "--auth=scram-sha-256",
      "--pwfile=" + passwordFile,
    ]);
  } finally {
    unlinkSync(passwordFile);
  }
  start(config, paths);
  try {
    const bootstrap = {
      ...clientOptions(config, "bootstrap"),
      database: "postgres",
    };
    await withClient(bootstrap, async (conn) => {
      for (const [name, key] of [
        [ownerRole, "migrate"],
        [runtimeRole, "runtime"],
        [backupRole, "backup"],
      ])
        await conn.query(
          "CREATE ROLE " +
            name +
            " LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '" +
            config[key] +
            "'",
        );
      await conn.query(
        "CREATE DATABASE " + config.database + " OWNER " + ownerRole,
      );
      await conn.query(
        "REVOKE CONNECT, TEMPORARY ON DATABASE " +
          config.database +
          " FROM PUBLIC",
      );
      await conn.query(
        "GRANT CONNECT ON DATABASE " +
          config.database +
          " TO " +
          runtimeRole +
          ", " +
          backupRole,
      );
    });
    if (apply) await migrate(config);
    writeFileSync(paths.configFile, JSON.stringify(config), {
      mode: 0o600,
      flag: "wx",
    });
    return config;
  } catch (error) {
    stopDatabase(purpose);
    throw error;
  }
}
export function stopDatabase(purpose) {
  const paths = clusterPaths(purpose);
  if (existsSync(resolve(paths.data, "postmaster.pid")))
    pgCommand(
      "pg_ctl",
      ["stop", "-w", "-t", "75", "-m", "fast", "-D", paths.data],
      { stdio: "ignore" },
    );
}

export function databaseRunning(purpose) {
  const paths = clusterPaths(purpose);
  return existsSync(resolve(paths.data, "postmaster.pid"));
}

export function setRestorePending(purpose, pending) {
  assert.match(purpose, /^restore_[a-f0-9]{16}$/);
  const marker = resolve(clusterPaths(purpose).dir, "restore.pending");
  if (pending) writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
  else unlinkSync(marker);
}
export async function inspect(config) {
  return withClient(clientOptions(config, "runtime"), async (conn) => {
    const result = await conn.query(
      "SELECT current_user AS role, current_database() AS database, host(inet_server_addr()) AS host, current_setting('server_version') AS version",
    );
    return result.rows[0];
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [command, purpose = "dev"] = process.argv.slice(2);
  try {
    if (command === "down") stopDatabase(purpose);
    else if (command === "up") {
      const config = await openDatabase(purpose);
      console.log(JSON.stringify({ postgres: await inspect(config) }));
    } else throw Error("Use: node scripts/d04-db.mjs up|down dev");
  } catch {
    console.error("Operação PostgreSQL D04 não concluída.");
    process.exitCode = 1;
  }
}
