import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { Client } from "@colyseus/sdk";
import pg from "pg";
import { startServer } from "../apps/server/dist/runtime.js";
import { CharacterStore } from "../apps/server/dist/database.js";
import { actor, cadence, until } from "./d03-harness.mjs";
import { appearances } from "./d04-fixtures.mjs";
import { backup, restoreToFreshDatabase } from "./d04-backup.mjs";
import { verifyArchive } from "./d04-backup-stream.mjs";
import {
  clientOptions,
  inspect,
  migrate,
  openDatabase,
  stopDatabase,
} from "./d04-db.mjs";

const purpose = "verify_" + randomBytes(6).toString("hex");
const config = await openDatabase(purpose);
const out = process.env.TECMON_TEST_EVIDENCE ?? ".local/d04/evidence/database";
await mkdir(out, { recursive: true });
const checks = {};
const password = randomBytes(21).toString("base64url");
const name = "ContaSintetica";
const origin = "http://127.0.0.1:5173";
const players = [];
let server, restored, restoreRuntime;

async function sql(config, command, values, role = "migrate") {
  const db = new pg.Client(clientOptions(config, role));
  await db.connect();
  try {
    return (await db.query(command, values)).rows;
  } finally {
    await db.end();
  }
}
async function request(
  runtime,
  path,
  { cookie, method = "GET", body, csrf = true, from = origin } = {},
) {
  const response = await fetch(runtime.http + "/api/v1/" + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(from ? { origin: from } : {}),
      ...(csrf ? { "x-tecmon-request": "1" } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const setCookie = response.headers.get("set-cookie");
  return {
    status: response.status,
    body: await response.json(),
    cookie: setCookie?.split(";")[0],
    httpOnly: !!setCookie?.includes("HttpOnly; SameSite=Strict; Path=/api/v1"),
  };
}
const post = (runtime, path, cookie, body = {}) =>
  request(runtime, path, { cookie, method: "POST", body });
const login = (runtime, username = name, attempt = password) =>
  post(runtime, "auth/login", undefined, { username, password: attempt });
const slots = (n) => ({
  slot: n,
  name: "Treinador Sintético",
  appearance: appearances,
});
const issue = (runtime, user, id) =>
  post(runtime, "characters/" + id + "/world-ticket", user);
const options = { httpPort: 0, realtimePort: 0 };
const runtimeDatabase = (config) => ({
  port: config.port,
  database: config.database,
  password: config.runtime,
});
async function runtimeFor(config) {
  const service = await startServer(
    options,
    false,
    undefined,
    undefined,
    runtimeDatabase(config),
  );
  service.allowWebOrigin(origin);
  return service;
}

try {
  checks.postgres = await inspect(config);
  checks.migration = await migrate(config);
  assert.equal(checks.migration[0].newlyApplied, false);
  const repeats = await Promise.all([migrate(config), migrate(config)]);
  assert.ok(
    repeats.every(
      (entry) =>
        entry[0].checksum === checks.migration[0].checksum &&
        !entry[0].newlyApplied,
    ),
  );
  const migrationName = "001_accounts_characters.sql";
  const migrationSource = await readFile(
    "migrations/d04/" + migrationName,
    "utf8",
  );
  const fixture = ".local/d04/private/migration-" + purpose;
  await mkdir(fixture);
  await writeFile(
    fixture + "/" + migrationName,
    migrationSource + "\n-- fixture alterada\n",
  );
  await assert.rejects(
    migrate(config, fixture),
    /Checksum de migração divergente/,
  );
  await writeFile(fixture + "/" + migrationName, migrationSource);
  await writeFile(
    fixture + "/002_rollback_test.sql",
    "CREATE TABLE tecmon.rollback_test (n integer); SELECT 1 / 0;",
  );
  await assert.rejects(migrate(config, fixture), { code: "22012" });
  assert.deepEqual(
    await sql(config, "SELECT to_regclass('tecmon.rollback_test') AS relation"),
    [{ relation: null }],
  );
  assert.deepEqual(
    await sql(
      config,
      "SELECT count(*)::integer AS count FROM tecmon.schema_migrations",
    ),
    [{ count: 1 }],
  );
  await assert.rejects(
    sql(
      config,
      "CREATE TABLE tecmon.denied_probe (n integer)",
      undefined,
      "runtime",
    ),
    { code: "42501" },
  );
  await assert.rejects(
    sql(
      config,
      "UPDATE tecmon.accounts SET status = 'disabled' WHERE false",
      undefined,
      "backup",
    ),
    { code: "42501" },
  );
  checks.databaseControls = {
    parallelMigrationReuse: true,
    migrationChecksumMismatch: true,
    ddlRollback: true,
    runtimeCannotCreateTables: true,
    backupReadOnly: true,
  };
  server = await runtimeFor(config);
  const oversized = await post(server, "auth/login", undefined, {
    username: name,
    password,
    padding: "x".repeat(2100),
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.body.code, "PAYLOAD_TOO_LARGE");
  for (const rejected of [
    { username: "", password },
    { username: "Usuário inválido", password },
    { username: "a".repeat(25), password },
    { username: name, password: "curta" },
    { username: name, password, email: "example.invalid" },
  ])
    assert.equal(
      (await post(server, "auth/register", undefined, rejected)).status,
      400,
    );
  const first = await Promise.all([
    post(server, "auth/register", undefined, { username: name, password }),
    post(server, "auth/register", undefined, {
      username: name.toLowerCase(),
      password,
    }),
  ]);
  assert.deepEqual(first.map((result) => result.status).sort(), [201, 409]);
  const account = first.find((r) => r.status === 201);
  assert.ok(account.httpOnly);
  assert.equal(
    (
      await request(server, "characters", {
        method: "POST",
        csrf: false,
        cookie: account.cookie,
        body: slots(1),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request(server, "characters", {
        cookie: account.cookie,
        from: "http://127.0.0.1:5174",
      })
    ).status,
    403,
  );
  const b = await login(server);
  const c = await login(server, name.toLowerCase());
  assert.ok([b, c].every((r) => r.status === 200 && r.httpOnly));
  assert.equal(new Set([account.cookie, b.cookie, c.cookie]).size, 3);
  const knownWrong = await login(server, name, password + "abc");
  const unknown = await login(server, "ContaAusente", password);
  assert.equal(knownWrong.status, 401);
  assert.equal(unknown.body.code, knownWrong.body.code);
  for (let i = 0; i < 4; i++) await login(server, name, password + "abc");
  assert.equal((await login(server)).status, 429);
  checks.authentication = {
    duplicates: first.map((r) => r.status).sort(),
    cookiesIndependent: true,
    httpOnly: true,
    csrfAndOrigin: true,
    genericFailure: true,
    lockout: true,
    malformedRegistrationRejected: true,
  };

  const raced = await Promise.all([
    post(server, "characters", account.cookie, slots(1)),
    post(server, "characters", b.cookie, slots(1)),
  ]);
  assert.deepEqual(raced.map((r) => r.status).sort(), [201, 409]);
  const second = await post(server, "characters", b.cookie, slots(2));
  const third = await post(server, "characters", c.cookie, slots(3));
  assert.deepEqual([second.status, third.status], [201, 201]);
  assert.equal(
    (await post(server, "characters", account.cookie, slots(4))).status,
    400,
  );
  const { characters } = (
    await request(server, "characters", { cookie: account.cookie })
  ).body;
  assert.equal(characters.length, 3);
  assert.equal(new Set(characters.map((p) => p.name)).size, 1);
  assert.equal(new Set(characters.map((p) => p.id)).size, 3);
  const target = characters[0].id;
  const outsider = await post(server, "auth/register", undefined, {
    username: "ContaExternaSintetica",
    password,
  });
  assert.equal((await issue(server, outsider.cookie, target)).status, 404);
  assert.equal(
    (await request(server, "characters/" + target, { cookie: outsider.cookie }))
      .status,
    404,
  );
  const cosmetic = { hair: 2, hairColor: 2, outfit: 3, outfitColor: 2 };
  assert.equal(
    (
      await request(server, "characters/" + target + "/appearance", {
        cookie: account.cookie,
        method: "PATCH",
        body: { ...cosmetic, skin: 1 },
      })
    ).status,
    400,
  );
  const edited = await request(server, "characters/" + target + "/appearance", {
    cookie: account.cookie,
    method: "PATCH",
    body: cosmetic,
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.appearance.base, appearances.base);
  assert.equal(edited.body.appearance.hair, 2);
  checks.characters = {
    concurrency: raced.map((r) => r.status).sort(),
    slots: characters.length,
    duplicateNames: true,
    separateIds: true,
    isolatedOwner: true,
    immutableBase: true,
  };

  const battle = await Promise.all([
    issue(server, account.cookie, target),
    issue(server, b.cookie, target),
  ]);
  assert.deepEqual(battle.map((entry) => entry.status).sort(), [200, 409]);
  const winningCookie = battle[0].status === 200 ? account.cookie : b.cookie;
  const session = await actor(
    server,
    "Controle principal",
    battle.find((entry) => entry.status === 200).body,
  );
  players.push(session);
  checks.ticketReplayRejected = await new Client(server.realtime)
    .consumeSeatReservation(
      battle.find((entry) => entry.status === 200).body.seat,
    )
    .then(
      async (room) => {
        await room.leave();
        return false;
      },
      () => true,
    );
  assert.ok(checks.ticketReplayRejected);
  for (const [index, sessionCookie] of [b.cookie, c.cookie].entries()) {
    const reservation = await issue(
      server,
      sessionCookie,
      characters[index + 1].id,
    );
    assert.equal(reservation.status, 200);
    players.push(await actor(server, "Controle adicional", reservation.body));
  }
  players.push(await actor(server, "Convidado Sintético"));
  assert.equal(server.world().sessions, 4);
  assert.equal(
    (
      await request(server, "characters/" + target + "/appearance", {
        cookie: account.cookie,
        method: "PATCH",
        body: cosmetic,
      })
    ).status,
    409,
  );
  const id = session.state.self.id;
  void session.room.leave(false);
  await until(
    () => session.reconnected === 1 && session.state?.self.id === id,
    "Reconexão autenticada",
  );
  session.direction = "west";
  const stop = cadence(() => session.control());
  try {
    await until(
      () => session.state?.map === "eldoria-route-01",
      "Transferência persistente",
    );
  } finally {
    stop();
  }
  const [stored] = await sql(
    config,
    "SELECT checkpoint_revision, control_generation, map_id, position_x, position_y, saved_at FROM tecmon.character_state WHERE character_id = $1",
    [target],
  );
  assert.equal(stored.map_id, "eldoria-route-01");
  assert.ok(Number(stored.checkpoint_revision) >= 2);
  session.room.reconnection.enabled = false;
  const status = await post(server, "auth/logout", winningCookie);
  assert.equal(status.status, 200);
  await until(() => !session.room.connection.isOpen, "Logout encerrou mundo");
  const final = (
    await sql(
      config,
      "SELECT map_id, checkpoint_revision, control_id FROM tecmon.character_state WHERE character_id = $1",
      [target],
    )
  )[0];
  assert.equal(final.control_id, null);
  assert.equal(final.map_id, "eldoria-route-01");
  assert.equal(
    (await request(server, "auth/session", { cookie: winningCookie })).status,
    401,
  );
  const other = winningCookie === account.cookie ? b.cookie : account.cookie;
  assert.equal(
    (await request(server, "auth/session", { cookie: other })).status,
    200,
  );
  checks.world = {
    sharedAccountWithThreeCharacters: true,
    guestAlongside: true,
    reconnected: true,
    persistedMap: final.map_id,
    revision: final.checkpoint_revision,
    logoutReleased: true,
  };
  for (const player of players) await player.close();
  players.length = 0;
  await server.close();
  server = await runtimeFor(config);
  const reserved = await issue(server, other, target);
  assert.equal(reserved.status, 200);
  const renewed = await actor(server, "Posição recuperada", reserved.body);
  players.push(renewed);
  assert.equal(renewed.state.map, final.map_id);
  assert.equal(renewed.state.self.x, stored.position_x);
  assert.equal(renewed.state.self.y, stored.position_y);
  checks.restart = { map: renewed.state.map, recoveredPosition: true };
  await renewed.close();
  players.length = 0;

  const [lifetimes] = await sql(
    config,
    "SELECT min(extract(epoch FROM expires_at - created_at))::float8 AS ttl FROM tecmon.auth_sessions",
  );
  assert.ok(lifetimes.ttl >= 86399 && lifetimes.ttl <= 86400);
  assert.equal(
    (await request(server, "auth/session", { cookie: other })).status,
    200,
  );
  const expiredSession = (
    await request(server, "auth/sessions", { cookie: other })
  ).body.sessions.find((entry) => entry.current);
  await sql(
    config,
    "UPDATE tecmon.auth_sessions SET created_at = clock_timestamp() - interval '24 hours', expires_at = statement_timestamp() WHERE id = $1",
    [expiredSession.id],
  );
  assert.equal(
    (await request(server, "auth/session", { cookie: other })).status,
    401,
  );
  checks.expiration = {
    configuredHours: 24,
    observedMinimumSeconds: lifetimes.ttl,
    expiredAtDatabaseBoundaryRejected: true,
    realWaitHours: 0,
  };

  await server.close();
  server = undefined;
  const direct = new CharacterStore(runtimeDatabase(config));
  try {
    await direct.start();
    const [auth] = await sql(
      config,
      'SELECT s.id, a.id AS "accountId", a.username, s.expires_at AS "expiresAt" FROM tecmon.auth_sessions s JOIN tecmon.accounts a ON a.id = s.account_id WHERE lower(a.username) = lower($1) AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp() LIMIT 1',
      [name],
    );
    assert.ok(auth);
    const { control, character } = await direct.acquire(auth, characters[1].id);
    const revision = BigInt(character.revision) + 1n;
    const operation = randomUUID();
    const state = {
      map: character.map,
      version: character.version,
      x: character.x,
      y: character.y,
      direction: character.direction,
      canRun: character.canRun,
    };
    await assert.rejects(
      direct.save(control, revision, operation, { ...state, x: -100 }),
      { code: "23514" },
    );
    assert.equal(
      (await direct.listCharacters(auth, characters[1].id))[0].revision,
      character.revision,
    );
    const firstCommit = await direct.save(control, revision, operation, state);
    const retry = await direct.save(control, revision, operation, state);
    assert.equal(retry.getTime(), firstCommit.getTime());
    await assert.rejects(direct.save(control, revision, randomUUID(), state), {
      code: "STALE",
    });
    await direct.release(control);
    const next = await direct.acquire(auth, characters[1].id);
    await assert.rejects(
      direct.save(control, revision + 1n, randomUUID(), state),
      { code: "STALE" },
    );
    await direct.release(next.control);
    checks.revisions = {
      rollbackOnConstraint: true,
      idempotentSameOperation: true,
      obsoleteRevisionRejected: true,
      obsoleteGenerationRejected: true,
    };
  } finally {
    await direct.close();
  }
  const snapshot = await backup(config, purpose);
  assert.ok(snapshot.protectedBytes > 0);
  const modified = await readFile(snapshot.final);
  modified[modified.length - 1] ^= 1;
  const altered = fixture + "/altered.enc";
  await writeFile(altered, modified);
  await assert.rejects(verifyArchive(altered, config.backupKey));
  const truncated = fixture + "/truncated.enc";
  await writeFile(truncated, modified.subarray(0, 20));
  await assert.rejects(verifyArchive(truncated, config.backupKey));
  restored = await restoreToFreshDatabase(snapshot.final, config.backupKey);
  const before = await sql(
    config,
    "SELECT count(*)::integer AS count FROM tecmon.characters",
  );
  const after = await sql(
    restored.config,
    "SELECT count(*)::integer AS count FROM tecmon.characters",
  );
  assert.deepEqual(before, after);
  assert.deepEqual(
    await sql(
      restored.config,
      "SELECT map_id, checkpoint_revision, control_id FROM tecmon.character_state WHERE character_id = $1",
      [target],
    ),
    [final],
  );
  const [{ count: restoreSessions }] = await sql(
    restored.config,
    "SELECT count(*)::integer AS count FROM tecmon.auth_sessions",
  );
  assert.equal(restoreSessions, 0);
  restoreRuntime = await runtimeFor(restored.config);
  const restoredLogin = await login(restoreRuntime);
  assert.equal(restoredLogin.status, 200);
  const resumedSeat = await issue(restoreRuntime, restoredLogin.cookie, target);
  assert.equal(resumedSeat.status, 200);
  const restoredActor = await actor(
    restoreRuntime,
    "Posição restaurada",
    resumedSeat.body,
  );
  players.push(restoredActor);
  assert.equal(restoredActor.state.map, final.map_id);
  assert.deepEqual(restoredActor.state.self.appearance, {
    ...appearances,
    ...cosmetic,
  });
  const telemetry = restoreRuntime.diagnostics();
  assert.equal(telemetry.database.instanceLock, 1);
  assert.ok(telemetry.database.commitMs.count > 0);
  assert.equal(telemetry.authentication.waiting, 0);
  await assert.rejects(
    restoreToFreshDatabase(snapshot.final, randomBytes(32).toString("hex")),
  );
  checks.backup = {
    encryptedBytes: snapshot.protectedBytes,
    backupMs: snapshot.durationMs,
    restoreMs: restored.durationMs,
    counts: before[0].count,
    tokensRestored: restoreSessions,
    passwordLoginAndWorldRestored: true,
    wrongKeyRejected: true,
    changedTagRejected: true,
    truncatedBackupRejected: true,
    version: snapshot.version,
    appearanceRestored: true,
  };
} catch (error) {
  checks.failure = { kind: error.name, message: error.message };
  process.exitCode = 1;
} finally {
  try {
    await Promise.allSettled(players.map((player) => player.close()));
    await restoreRuntime?.close();
    await server?.close();
  } catch {
    checks.runtimeCleanupFailed = true;
    process.exitCode = 1;
  }
  checks.clusterCleanupFailed = 0;
  for (const cluster of [restored?.purpose, purpose].filter(Boolean)) {
    try {
      stopDatabase(cluster);
    } catch {
      checks.clusterCleanupFailed++;
      process.exitCode = 1;
    }
  }
  await writeFile(out + "/integration.json", JSON.stringify(checks, null, 2));
  console.log(JSON.stringify(checks));
}
