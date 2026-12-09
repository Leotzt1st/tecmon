import { Client } from "@colyseus/sdk";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { createRequire } from "node:module";
import { writeHeapSnapshot } from "node:v8";
import { setTimeout as sleep } from "node:timers/promises";
import { startServer } from "../apps/server/dist/runtime.js";

const filename = fileURLToPath(import.meta.url);
if (process.argv[2] === "--worker") {
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  const runtime = await startServer({ httpPort: 0, realtimePort: 0 });
  process.send({ http: runtime.http, realtime: runtime.realtime });
  let closed = false;
  async function closeWorker() {
    if (closed) return;
    closed = true;
    delay.disable();
    await runtime.close();
    if (process.connected) process.disconnect();
  }
  process.once("disconnect", () => void closeWorker());
  process.on("message", async (message) => {
    if (message === "stats") {
      process.send({
        at: performance.now(),
        cpu: process.cpuUsage(),
        memory: process.memoryUsage(),
        resources: process.getActiveResourcesInfo(),
        delay: { p95Ms: delay.percentile(95) / 1e6, maxMs: delay.max / 1e6 },
        world: runtime.world(),
      });
      delay.reset();
    } else if (message?.snapshot) {
      process.send({ snapshot: writeHeapSnapshot(message.snapshot) });
    } else if (message?.retireTestRoom) {
      const { matchMaker } = createRequire(
        new URL("../apps/server/package.json", import.meta.url),
      )("@colyseus/core");
      const room = matchMaker.getLocalRoomById(message.retireTestRoom);
      if (room) await room.disconnect();
      process.send({ retired: !!room });
    } else if (message === "close") {
      await closeWorker();
    }
  });
}

export async function isolatedServer() {
  const child = fork(filename, ["--worker"], {
    execArgv: [],
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    windowsHide: true,
  });
  function receive(command) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        finish();
        reject(Error("Timeout servidor isolado"));
      }, 30000);
      const end = (code) => {
        finish();
        reject(Error("Servidor isolado saiu: " + code));
      };
      const message = (value) => {
        finish();
        resolve(value);
      };
      function finish() {
        clearTimeout(timer);
        child.off("exit", end);
        child.off("message", message);
      }
      child.once("message", message);
      child.once("exit", end);
      if (command) child.send(command);
    });
  }
  const address = await receive().catch((error) => {
    child.kill();
    throw error;
  });
  return {
    ...address,
    stats: () => receive("stats"),
    snapshot: (path) => receive({ snapshot: path }),
    retireTestRoom: (id) => receive({ retireTestRoom: id }),
    close: () =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill();
          reject(Error("Serviço de teste demorou a fechar"));
        }, 12000);
        child.once("exit", (code) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else reject(Error("Exit " + code));
        });
        child.send("close");
      }),
  };
}

export const appearance = {
  base: 1,
  skin: 1,
  hair: 1,
  hairColor: 1,
  outfit: 1,
  outfitColor: 1,
};

export function cadence(call, period = 50) {
  let next = performance.now() + period;
  let timer;
  function schedule() {
    timer = setTimeout(
      () => {
        const now = performance.now();
        if (now + 1 >= next) {
          call();
          next = now - next >= period ? now + period : next + period;
        }
        schedule();
      },
      Math.max(1, next - performance.now()),
    );
  }
  schedule();
  return () => clearTimeout(timer);
}
export async function admission(server, name, patch = {}) {
  const response = await fetch(server.http + "/api/v1/world/guest", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ v: 1, name, appearance, ...patch }),
    signal: AbortSignal.timeout(6000),
  });
  return { status: response.status, ...(await response.json()) };
}
export async function until(predicate, label, timeout = 9000) {
  const end = performance.now() + timeout;
  do {
    const value = predicate();
    if (value) return value;
    await sleep(20);
  } while (performance.now() < end);
  throw Error(label);
}

export async function actor(server, name, reservation, holdTransfer = false) {
  const sdk = new Client(server.realtime);
  const entry = reservation ?? (await admission(server, name));
  if (!entry.seat) throw Error(entry.code);
  const agent = {
    room: null,
    state: null,
    lastFull: null,
    seq: 0,
    events: [],
    direction: null,
    run: false,
    transfer: null,
    offer: null,
    offers: 0,
    inTransit: false,
    reconnected: 0,
    drops: 0,
    metrics: {
      packets: 0,
      jsonBytes: 0,
      full: 0,
      deltas: 0,
      ups: 0,
      removals: 0,
      wirePayload: 0,
      wireSent: 0,
      inputCount: 0,
      inputJsonBytes: 0,
    },
  };
  function listen(room) {
    agent.room = room;
    agent.state = null;
    agent.lastFull = null;
    agent.seq = 0;
    agent.inTransit = false;
    room.reconnection.minUptime = 0;
    room.reconnection.minDelay = 150;
    room.reconnection.maxDelay = 500;
    room.reconnection.maxRetries = 8;
    room.onReconnect(() => {
      agent.reconnected++;
    });
    room.onDrop(() => {
      if (agent.room === room && !agent.inTransit) agent.drops++;
    });
    room.onMessage("world", (event) => {
      if (agent.room !== room) return;
      agent.metrics.packets++;
      agent.metrics.jsonBytes += Buffer.byteLength(JSON.stringify(event));
      if (event.type === "state") {
        agent.metrics[event.full ? "full" : "deltas"]++;
        agent.metrics.ups += event.up.length + (event.motion?.length ?? 0);
        agent.metrics.removals += event.left.length;
        agent.state = event;
        if (event.full) agent.lastFull = event;
      } else if (event.type === "transfer") {
        agent.direction = null;
        agent.offer = event;
        agent.offers++;
        if (holdTransfer) return;
        agent.transfer = agent.confirmTransfer();
        void agent.transfer.catch(() => {
          agent.inTransit = false;
        });
      } else {
        agent.events.push(event);
        if (agent.events.length > 40) agent.events.shift();
      }
    });
    const events = room.connection.events;
    const send = room.connection.send.bind(room.connection);
    room.connection.send = (data) => {
      agent.metrics.wireSent += data.byteLength ?? 0;
      send(data);
    };
    const original = events.onmessage;
    events.onmessage = (event) => {
      const data = event.data;
      agent.metrics.wirePayload +=
        typeof data === "string"
          ? Buffer.byteLength(data)
          : (data?.byteLength ?? data?.size ?? 0);
      original(event);
    };
    if (process.env.D03_COMPACT === "1")
      room.send("world", { v: 1, type: "compact" });
  }
  listen(await sdk.consumeSeatReservation(entry.seat));
  await until(() => agent.state, "Snapshot inicial");
  agent.confirmTransfer = async () => {
    const previous = agent.room;
    agent.inTransit = true;
    try {
      const next = await sdk.consumeSeatReservation(agent.offer.seat);
      agent.offer = null;
      listen(next);
      void previous.leave();
    } finally {
      agent.inTransit = false;
    }
  };
  agent.send = (value) => {
    agent.metrics.inputCount++;
    agent.metrics.inputJsonBytes += Buffer.byteLength(JSON.stringify(value));
    agent.room.send("world", value);
  };
  agent.control = () => {
    if (!agent.state || !agent.room.connection.isOpen) return;
    agent.send({
      v: 1,
      type: "move",
      map: agent.state.map,
      seq: ++agent.seq,
      direction: agent.direction,
      run: agent.run,
    });
  };
  agent.close = async () => {
    await agent.transfer?.catch(() => {});
    await agent.room.leave();
  };
  agent.drive = async (direction, ms) => {
    const end = performance.now() + ms;
    agent.direction = direction;
    while (performance.now() < end) {
      agent.control();
      await sleep(50);
    }
    agent.direction = null;
    agent.control();
  };
  return agent;
}
