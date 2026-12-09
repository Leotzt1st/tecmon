import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import {
  actor,
  admission,
  cadence,
  isolatedServer,
  until,
} from "./d03-harness.mjs";

const out = resolve(".local/d03/evidence/load");
await mkdir(out, { recursive: true });
const scenarios = [];
const write = () =>
  writeFile(
    resolve(
      out,
      process.argv.includes("--bench")
        ? "benchmark-simulated.json"
        : "network.json",
    ),
    JSON.stringify(scenarios, null, 2),
  );
const report = async (result) => {
  scenarios.push(result);
  await write();
  console.log(JSON.stringify(result));
};
const purpose = process.argv[2];

if (purpose === "--bench") {
  const n = Number(process.argv[3] ?? 60);
  if (!Number.isInteger(n) || n < 1 || n > 60)
    throw Error("Duração deve estar entre 1 e 60 segundos");
  const config = [
    { id: "B01", count: 5, distribution: false, moving: true },
    { id: "B02", count: 10, distribution: false, moving: true },
    { id: "B03", count: 25, distribution: false, moving: true },
    { id: "B04", count: 25, distribution: false, moving: false },
    { id: "B05", count: 25, distribution: true, moving: true },
  ];
  for (const scenario of config)
    for (let sample = 1; sample <= 3; sample++) {
      const server = await isolatedServer();
      const agents = [];
      const record = { ...scenario, sample, valid: false };
      try {
        for (let i = 0; i < scenario.count; i++)
          agents.push(await actor(server, "Sintético " + (i + 1)));
        if (scenario.distribution) {
          await Promise.all(agents.map((a) => a.drive("east", 450)));
          await Promise.all(
            agents.map((a, i) => a.drive(i < 13 ? "north" : "south", 1800)),
          );
          await Promise.all(
            agents.map((a, i) => a.drive(i % 2 === 0 ? "east" : "west", 3000)),
          );
          await Promise.all(
            agents.map((a, i) => a.drive(i < 13 ? "north" : "south", 1700)),
          );
        }
        await sleep(300);
        const before = await server.stats();
        const first = agents.map((a) => ({ ...a.metrics }));
        const started = performance.now();
        let repeat = 0;
        const views = new Map();
        const stop = cadence(() => {
          for (const [i, a] of agents.entries()) {
            a.direction = scenario.moving
              ? ["north", null, "south", null][
                  Math.floor(repeat / 11 + (i % 2)) % 4
                ]
              : null;
            a.control();
            if (a.state)
              views.set(a.state.map, (views.get(a.state.map) ?? 0) + 1);
          }
          repeat++;
        }, 50);
        await sleep(n * 1000);
        while (performance.now() - started < n * 1000) await sleep(1);
        stop();
        const durationMs = performance.now() - started;
        const after = await server.stats();
        const stats = Object.fromEntries(
          Object.entries(after.world)
            .filter(([, value]) => typeof value === "number")
            .map(([key, value]) => [key, value - before.world[key]]),
        );
        const metrics = {};
        for (const [i, a] of agents.entries())
          for (const [key, value] of Object.entries(a.metrics))
            metrics[key] = (metrics[key] ?? 0) + value - first[i][key];
        Object.assign(record, {
          durationMs,
          before,
          after,
          stats,
          metrics,
          observedMaps: Object.fromEntries(views),
          finalPositions: agents.map((a) => ({
            map: a.state?.map,
            x: a.state?.self.x,
            y: a.state?.self.y,
          })),
          valid: durationMs >= n * 1000,
        });
        for (const a of agents) await a.close();
        await until(
          () => agents.every((a) => !a.room.connection.isOpen),
          "Encerrar clientes",
        );
        record.afterClose = await server.stats();
      } catch (error) {
        record.error = error.message;
        record.valid = false;
      } finally {
        try {
          await server.close();
        } finally {
          await report(record);
        }
      }
    }
} else if (purpose === "--expiry") {
  const server = await isolatedServer();
  try {
    const a = await actor(server, "Teste Expiração");
    a.room.reconnection.enabled = false;
    await a.room.leave(false);
    await sleep(200);
    const held = await admission(server, "teste expiração");
    assert.equal(held.code, "NAME_TAKEN");
    const started = performance.now();
    let active = await server.stats();
    while (active.world.sessions && performance.now() - started < 124000) {
      await sleep(500);
      active = await server.stats();
    }
    assert.equal(active.world.sessions, 0);
    const b = await actor(server, "Teste Expiração");
    await b.close();
    const result = {
      scenario: "expiração-real",
      elapsedMs: performance.now() - started,
      held: held.code,
      expired: true,
      after: await server.stats(),
    };
    await writeFile(
      resolve(out, "expiry.json"),
      JSON.stringify(result, null, 2),
    );
    console.log(JSON.stringify(result));
  } finally {
    await server.close();
  }
} else {
  const server = await isolatedServer();
  const a = [];
  try {
    assert.equal((await admission(server, "Admin")).code, "INVALID");
    assert.equal(
      (await admission(server, "Pessoa Teste", { v: 9 })).code,
      "VERSION",
    );
    assert.equal(
      (await admission(server, "Pessoa Teste", { appearance: { base: 400 } }))
        .code,
      "INVALID",
    );
    for (let i = 0; i < 24; i++)
      a.push(await actor(server, "Sessão " + (i + 1)));
    const reserved = await admission(server, "Sessão 25");
    assert.ok(reserved.seat);
    assert.equal(
      (await admission(server, "Sessão Reserva Extra")).code,
      "FULL",
    );
    a.push(await actor(server, "Sessão 25", reserved));
    await until(() => a[0].state.connected === 25, "Lotação 25");
    assert.equal((await admission(server, "Sessão Extra")).code, "FULL");
    assert.equal((await admission(server, "SESSÃO 1")).code, "NAME_TAKEN");
    await report({
      scenario: "L08-capacidade",
      connected: a[0].state.connected,
      reservedOverflow: "FULL",
      overflow: "FULL",
      duplicate: "NAME_TAKEN",
      stats: await server.stats(),
    });
    const first = a[0],
      second = a[1];
    const x = first.state.self.x;
    const malformed = [
      {
        v: 1,
        type: "move",
        map: first.state.map,
        seq: 1,
        direction: "east",
        run: false,
        x: 2000,
      },
      {
        v: 1,
        type: "move",
        map: first.state.map,
        seq: 2,
        direction: "northeast",
        run: true,
      },
      {
        v: 1,
        type: "move",
        map: "workshop",
        seq: 3,
        direction: "east",
        run: false,
      },
    ];
    malformed.forEach((value) => first.send(value));
    await sleep(250);
    assert.equal(first.state.self.x, x);
    first.send({
      v: 1,
      type: "chat",
      text: "Tentativa inválida",
      name: "Outro",
    });
    await sleep(60);
    assert.equal(second.events.filter((x) => x.type === "chat").length, 0);
    for (let i = 0; i < 6; i++)
      first.send({ v: 1, type: "chat", text: "Mensagem sintética " + i });
    await until(
      () => second.events.filter((x) => x.type === "chat").length === 5,
      "Chat autorizado",
    );
    await sleep(200);
    assert.equal(second.events.filter((x) => x.type === "chat").length, 5);
    first.run = true;
    first.direction = "east";
    for (let i = 0; i < 8; i++) {
      first.control();
      await sleep(50);
    }
    assert.equal(first.state.self.canRun, false);
    assert.ok(first.state.self.x - x <= 34);
    const seq = first.seq;
    first.direction = null;
    first.control();
    const stopped = await until(
      () =>
        first.state.self.ack > seq &&
        first.state.self.gait === "idle" &&
        first.state.self.x,
      "Parada confirmada",
    );
    first.send({
      v: 1,
      type: "move",
      map: first.state.map,
      seq,
      direction: "east",
      run: true,
    });
    await sleep(250);
    assert.equal(first.state.self.x, stopped);
    const originalId = first.state.self.id;
    void first.room.leave(false);
    await until(
      () => first.reconnected === 1 && first.state.self.id === originalId,
      "Reconexão real",
    );
    assert.equal(first.state.self.x, stopped);
    assert.equal(first.state.self.ack, seq + 1);
    await report({
      scenario: "L07/N6/N8",
      reconnections: first.reconnected,
      chatDelivered: 5,
      duplicateRejected: true,
      positionPreserved: true,
      stats: await server.stats(),
    });

    const leftGroup = [first, ...a.slice(2, 9)];
    const rightGroup = [second, ...a.slice(9, 17)];
    await Promise.all([
      ...leftGroup.map((p) => p.drive("west", 3400)),
      ...rightGroup.map((p) => p.drive("east", 3400)),
    ]);
    await until(
      () =>
        first.state?.map === "eldoria-route-01" &&
        second.state?.map === "eldoria-route-02",
      "Portais para duas salas",
      14000,
    );
    assert.equal(first.state.connected, leftGroup.length);
    assert.equal(second.state.connected, rightGroup.length);
    await first.drive("west", 750);
    await until(
      () => first.state?.map === "eldoria-starter-town",
      "Retorno à Vila",
    );
    await report({
      scenario: "L06-salas",
      portalsAndReturn: true,
      distribution: [
        leftGroup.length - 1,
        rightGroup.length,
        25 - leftGroup.length - rightGroup.length + 1,
      ],
      stats: await server.stats(),
    });
    for (const item of a) await item.close();
    const steps = [];
    for (let i = 0; i < 100; i++) {
      const client = await actor(server, "Ciclo " + (i + 1));
      if (i % 10 === 9) {
        const id = client.state.self.id;
        void client.room.leave(false);
        await until(
          () => client.reconnected === 1 && client.state?.self.id === id,
          "Reconexão na rotatividade",
        );
      }
      await client.close();
      if (i % 10 === 9) steps.push({ cycle: i + 1, ...(await server.stats()) });
    }
    await report({
      scenario: "L09-rotatividade",
      cycles: 100,
      reconnections: 10,
      steps,
    });
    assert.equal((await server.stats()).world.sessions, 0);
  } finally {
    for (const item of a) await item.close().catch(() => {});
    await server.close();
  }
}
