import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import {
  fits,
  mapIds,
  startingMap,
  validateMap,
} from "../packages/world-engine/src/map.ts";
import { actor, cadence, isolatedServer, until } from "./d03-harness.mjs";

const seconds = Number(process.argv[2] ?? 1800);
assert.ok(Number.isInteger(seconds) && seconds > 0 && seconds <= 1800);
process.env.D03_COMPACT = "1";
const out = ".local/d03-final/evidence/sdk-" + seconds;
await mkdir(out, { recursive: true });
const maps = new Map(
  await Promise.all(
    mapIds.map(async (id) => [
      id,
      validateMap(
        JSON.parse(await readFile("game-data/maps/" + id + ".json", "utf8")),
        id,
      ),
    ]),
  ),
);
const server = await isolatedServer();
const players = [];
const result = {
  expected: 25,
  plannedSeconds: seconds,
  samples: 0,
  minimumActive: 25,
  errors: [],
  rtt: [],
};
let stop;
let started;
const path = out + "/samples.ndjson";
await writeFile(path, "");
try {
  for (let i = 0; i < 25; i++)
    players.push(await actor(server, "Soak SDK " + (i + 1)));
  await sleep(750);
  result.before = await server.stats();
  started = performance.now();
  let inputs = 0;
  stop = cadence(() => {
    inputs++;
    const phase = Math.floor((performance.now() - started) / 1000) % 150;
    for (const [i, player] of players.entries()) {
      const state = player.state;
      if (!state) continue;
      const y = state.self.y;
      if (i < 12 && phase >= 8 && phase < 25 && state.map === startingMap)
        player.direction = y < 390 ? "south" : y > 394 ? "north" : "west";
      else if (
        i < 12 &&
        phase >= 31 &&
        phase < 48 &&
        state.map === "eldoria-route-01"
      )
        player.direction = "west";
      else if (phase >= 65 && phase < 88)
        player.direction = ["east", "south", "west", "north", null][
          (i + Math.floor(inputs / 45)) % 5
        ];
      else
        player.direction = ["north", null, "south", null][
          (i + Math.floor(inputs / 20)) % 4
        ];
      player.control();
    }
    if (inputs % 600 === 0)
      players[Math.floor(inputs / 600) % players.length].send({
        v: 1,
        type: "chat",
        text: "Pulso sintético de estabilidade",
      });
  });
  while (true) {
    const timeMs = performance.now() - started;
    const snapshot = await server.stats();
    const online = Object.values(snapshot.world.activeByMap).reduce(
      (a, b) => a + b,
      0,
    );
    result.samples++;
    result.minimumActive = Math.min(result.minimumActive, online);
    assert.equal(online, 25);
    assert.ok(players.every((p) => p.room.connection.isOpen || p.inTransit));
    assert.ok(players.every((p) => !p.drops));
    const states = players.map((p) => p.state).filter(Boolean);
    assert.equal(new Set(states.map((p) => p.self.id)).size, states.length);
    assert.ok(states.every((p) => fits(maps.get(p.map), p.self)));
    const first = players[24];
    const pingId = result.samples;
    const pingStart = performance.now();
    first.send({ v: 1, type: "ping", id: pingId });
    await until(
      () => first.events.some((e) => e.type === "pong" && e.id === pingId),
      "Pong soak",
    );
    result.rtt.push(performance.now() - pingStart);
    await appendFile(
      path,
      JSON.stringify({
        timeMs,
        online,
        rttPollingMs: result.rtt.at(-1),
        ...snapshot,
        bytesReceived: players.reduce(
          (sum, p) => sum + p.metrics.wirePayload,
          0,
        ),
        bytesSent: players.reduce((sum, p) => sum + p.metrics.wireSent, 0),
      }) + "\n",
    );
    if (timeMs >= seconds * 1000) break;
    await sleep(Math.min(5000, seconds * 1000 - timeMs));
  }
  result.durationMs = performance.now() - started;
  result.after = await server.stats();
  result.hz =
    (result.after.world.ticks - result.before.world.ticks) /
    6 /
    (result.durationMs / 1000);
  assert.ok(result.hz >= 19 && result.hz <= 21);
  if (seconds === 1800) {
    assert.ok(result.after.world.transfers > 0);
    assert.ok(result.after.world.chats > 0);
  }
} catch (error) {
  result.errors.push(error.message);
  process.exitCode = 1;
} finally {
  stop?.();
  result.durationMs ??= started ? performance.now() - started : 0;
  try {
    await Promise.all(players.map((p) => p.close()));
    result.cleanup = await server.stats();
    assert.equal(result.cleanup.world.sessions, 0);
    assert.equal(result.cleanup.world.reserved, 0);
  } catch (error) {
    result.errors.push(error.message);
    process.exitCode = 1;
  } finally {
    await server.close();
    result.valid = result.durationMs >= seconds * 1000 && !result.errors.length;
    await writeFile(out + "/result.json", JSON.stringify(result, null, 2));
  }
}
console.log(
  JSON.stringify({
    plannedSeconds: seconds,
    valid: result.valid,
    durationMs: result.durationMs,
    minimumActive: result.minimumActive,
    hz: result.hz,
  }),
);
