import { connect, createServer } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { actor, cadence, isolatedServer, until } from "./d03-harness.mjs";

const evidence = resolve(".local/d03/evidence/load");
await mkdir(evidence, { recursive: true });
const app = await isolatedServer();
const connections = new Set();
let held;
const peerPort = Number(new URL(app.realtime).port);
const relay = createServer((local) => {
  const upstream = connect(peerPort, "127.0.0.1");
  held = upstream;
  for (const socket of [local, upstream]) {
    connections.add(socket);
    socket.once("close", () => {
      local.destroy();
      upstream.destroy();
      connections.delete(socket);
    });
    socket.once("error", () => {
      local.destroy();
      upstream.destroy();
    });
  }
  local.pipe(upstream).pipe(local);
});
await new Promise((done) => relay.listen(0, "127.0.0.1", done));
const agents = [];
let stop;
try {
  for (let i = 0; i < 24; i++)
    agents.push(await actor(app, "Pressão " + (i + 1)));
  const slow = await actor(
    { http: app.http, realtime: "http://127.0.0.1:" + relay.address().port },
    "Leitura Lenta",
  );
  agents.push(slow);
  await until(() => agents[0].state.connected === 25, "Sala cheia");
  const before = await app.stats();
  const first = agents[0].metrics.packets;
  held.pause();
  const start = performance.now();
  let step = 0;
  stop = cadence(() => {
    for (const a of agents.slice(0, 24)) {
      a.direction = step % 16 < 8 ? "north" : "south";
      a.control();
    }
    step++;
  }, 50);
  await sleep(35000);
  held.resume();
  stop();
  const durationMs = performance.now() - start;
  const after = await app.stats();
  const healthyPackets = agents[0].metrics.packets - first;
  assert.ok(healthyPackets > 400);
  const result = {
    scenario: "L10",
    durationMs,
    healthyPackets,
    pause: "socket TCP próprio do relay",
    before,
    after,
    backpressureEvents: after.world.backpressure - before.world.backpressure,
    healthyClientOpen: agents[0].room.connection.isOpen,
  };
  const file = resolve(evidence, "slow-client.json");
  await writeFile(file, JSON.stringify(result, null, 2));
  await sleep(1200);
  for (const a of agents) await a.close();
  await until(
    () => agents.every((a) => !a.room.connection.isOpen),
    "Sockets encerrados",
  );
  result.immediateCleanup = await app.stats();
  result.cleanup = result.immediateCleanup;
  const expiry = performance.now() + 123000;
  while (result.cleanup.world.sessions && performance.now() < expiry) {
    await sleep(1000);
    result.cleanup = await app.stats();
  }
  await writeFile(file, JSON.stringify(result, null, 2));
  assert.equal(result.cleanup.world.sessions, 0);
  console.log(JSON.stringify(result));
} finally {
  stop?.();
  held?.resume();
  for (const a of agents) await a.close().catch(() => {});
  for (const socket of connections) socket.destroy();
  await new Promise((done) => relay.close(done));
  await app.close();
}
