import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  actor,
  admission,
  cadence,
  isolatedServer,
  until,
} from "./d03-harness.mjs";

const evidence = ".local/d03-final/evidence/memory";
const snapshots = ".local/d03-final/private/heap";
await mkdir(evidence, { recursive: true });
await mkdir(snapshots, { recursive: true });
process.env.D03_COMPACT = "1";
const server = await isolatedServer();
const report = {
  completed: 0,
  voluntary: 0,
  reconnected: 0,
  transferred: 0,
  expired: 0,
  errors: [],
  telemetry: [],
};
let open;
const cohort = [];
async function record() {
  report.telemetry.push({ cycle: report.completed, ...(await server.stats()) });
  if ([0, 100, 200].includes(report.completed))
    await server.snapshot(
      resolve(snapshots, "server-" + report.completed + ".heapsnapshot"),
    );
}
try {
  await record();
  for (let i = 0; i < 180; i++) {
    open = await actor(server, "Ciclo SDK " + (i + 1));
    const id = open.state.self.id;
    if (i >= 120 && i < 160) {
      const leave = open.room.leave(false);
      await until(
        () => open.reconnected === 1 && open.state?.self.id === id,
        "Reconexão do ciclo",
      );
      void leave;
      report.reconnected++;
    } else if (i >= 160) {
      open.direction = "west";
      const stop = cadence(() => open.control());
      try {
        await until(
          () =>
            open.state?.map === "eldoria-route-01" && open.state.self.id === id,
          "Rota do ciclo",
        );
      } finally {
        stop();
      }
      report.transferred++;
    } else report.voluntary++;
    await open.close();
    open = undefined;
    report.completed++;
    if (report.completed % 20 === 0) await record();
  }
  for (let i = 0; i < 20; i++) {
    const name = "Expiração SDK " + (i + 1);
    const player = await actor(server, name);
    cohort.push(player);
    player.room.reconnection.enabled = false;
    await player.room.leave(false);
  }
  await sleep(100);
  const entered = await server.stats();
  assert.equal(entered.world.offline, 20);
  const expirationStart = performance.now();
  do {
    if (!(await server.stats()).world.sessions) break;
    await sleep(500);
  } while (performance.now() - expirationStart < 124000);
  assert.equal((await server.stats()).world.sessions, 0);
  report.expirationAfterLastDropMs = performance.now() - expirationStart;
  for (let i = 0; i < 20; i++)
    assert.ok((await admission(server, "Expiração SDK " + (i + 1))).seat);
  report.expired = 20;
  report.completed += report.expired;
  // The admission checks succeeded without consuming their seats. Wait for cleanup.
  await sleep(8250);
  await record();
  report.cleanup = await server.stats();
  assert.equal(report.cleanup.world.sessions, 0);
  assert.equal(report.cleanup.world.reserved, 0);
  assert.equal(report.cleanup.world.bufferedBytes, 0);
} catch (error) {
  report.errors.push(error.message);
  process.exitCode = 1;
} finally {
  await open?.close();
  for (const player of cohort) await player.close();
  await server.close();
  await writeFile(
    evidence + "/sdk-cycles.json",
    JSON.stringify(report, null, 2),
  );
  console.log(
    JSON.stringify({
      completed: report.completed,
      voluntary: report.voluntary,
      reconnected: report.reconnected,
      transferred: report.transferred,
      expired: report.expired,
      errors: report.errors,
    }),
  );
}
