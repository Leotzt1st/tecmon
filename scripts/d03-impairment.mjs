import { connect, createServer } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { actor, isolatedServer, until } from "./d03-harness.mjs";

async function delayedTcp(endpoint, oneWay, jitter) {
  const target = new URL(endpoint);
  const sockets = new Set();
  const listener = createServer((inbound) => {
    const upstream = connect(Number(target.port), "127.0.0.1");
    sockets.add(inbound);
    sockets.add(upstream);
    const timers = new Set();
    function end() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      sockets.delete(inbound);
      sockets.delete(upstream);
      inbound.destroy();
      upstream.destroy();
    }
    for (const socket of [inbound, upstream]) {
      socket.setNoDelay(true);
      socket.on("close", end);
      socket.on("error", end);
    }
    function bridge(source, dest) {
      let next = 0,
        count = 0,
        pending = 0;
      source.on("data", (data) => {
        const variance = jitter * [0, 0.75, -0.5, 0.35, -0.25][count++ % 5];
        next = Math.max(next + 0.01, performance.now() + oneWay + variance);
        pending += data.byteLength;
        if (pending > 128 * 1024) source.pause();
        const timer = setTimeout(
          () => {
            timers.delete(timer);
            pending -= data.byteLength;
            if (!dest.destroyed) dest.write(data);
            if (pending < 64 * 1024) source.resume();
          },
          Math.max(0, next - performance.now()),
        );
        timers.add(timer);
      });
    }
    bridge(inbound, upstream);
    bridge(upstream, inbound);
  });
  await new Promise((done, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", done);
  });
  return {
    url: "http://127.0.0.1:" + listener.address().port,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((done) => listener.close(done));
    },
  };
}

const out = resolve(".local/d03/evidence/load");
await mkdir(out, { recursive: true });
const server = await isolatedServer();
const results = [];
try {
  let n = 0;
  for (const [delay, jitter] of [
    [0, 0],
    [25, 0],
    [50, 0],
    [100, 0],
    [150, 0],
    [50, 30],
  ]) {
    const proxy = await delayedTcp(server.realtime, delay, jitter);
    let simulated;
    try {
      simulated = await actor(
        { http: server.http, realtime: proxy.url },
        "Rede Teste " + n,
      );
      const ping = [];
      for (let id = 1; id <= 8; id++) {
        const began = performance.now();
        simulated.send({ v: 1, type: "ping", id });
        await until(
          () => simulated.events.find((e) => e.type === "pong" && e.id === id),
          "Pong local",
          3000,
        );
        ping.push(performance.now() - began);
      }
      const before = simulated.state.self;
      await simulated.drive("south", 500);
      await until(
        () => simulated.state.self.ack >= simulated.seq,
        "Ack com atraso",
        4000,
      );
      const after = simulated.state.self;
      assert.ok(after.y > before.y && after.y - before.y <= 48);
      assert.equal(after.gait, "idle");
      results.push({
        id: "N" + n,
        oneWayDelayMs: delay,
        jitterMs: jitter,
        observedRoundTripsMs: ping,
        movedPx: after.y - before.y,
        ack: after.ack,
        transport: simulated.metrics,
        pass: true,
      });
    } catch (error) {
      results.push({
        id: "N" + n,
        oneWayDelayMs: delay,
        jitterMs: jitter,
        error: error.message,
        pass: false,
      });
    } finally {
      await simulated?.close();
      await proxy.close();
      n++;
    }
  }
} finally {
  await server.close();
  await writeFile(
    resolve(out, "impairment.json"),
    JSON.stringify(results, null, 2),
  );
}
console.log(JSON.stringify(results));
if (results.some((item) => !item.pass)) process.exitCode = 1;
