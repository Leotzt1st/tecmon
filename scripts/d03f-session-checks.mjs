import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@colyseus/sdk";
import {
  fits,
  mapIds,
  onPortal,
  startingMap as city,
  validateMap,
} from "../packages/world-engine/src/map.ts";
import { actor, cadence, isolatedServer, until } from "./d03-harness.mjs";
import { advanceMovement } from "../packages/world-engine/src/motion.ts";

const out = ".local/d03-final/evidence/session-checks";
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
const west = "eldoria-route-01";
const east = "eldoria-route-02";
const results = [];
const selected = process.argv.slice(2);
const redact = (cause) =>
  cause instanceof Error ? cause.stack : String(cause);
process.env.D03_COMPACT = "1";

async function run(id, test, repetition = 1) {
  if (selected.length && !selected.includes(id)) return;
  const runtime = await isolatedServer();
  const actors = [];
  const add = async (name, hold = false) => {
    const player = await actor(runtime, name, undefined, hold);
    actors.push(player);
    return player;
  };
  try {
    const proof = await test(runtime, add);
    results.push({ id, repetition, pass: true, ...proof });
  } catch (error) {
    results.push({ id, repetition, pass: false, error: redact(error) });
  } finally {
    await Promise.all(actors.map((p) => p.close()));
    await runtime.close();
    await writeFile(
      out + (selected.length ? "/focused.json" : "/results.json"),
      JSON.stringify(results, null, 2),
    );
  }
}

async function step(player, direction) {
  player.direction = direction;
  player.control();
  await until(
    () => player.state?.self.ack === player.seq,
    "Confirmação de movimento",
  );
}
async function steer(players, direction, arrived) {
  const stop = cadence(() => {
    for (const player of players) {
      if (!arrived(player)) {
        player.direction = direction;
        player.control();
      }
    }
  });
  try {
    await until(() => players.every(arrived), "Barreira do percurso", 12000);
  } finally {
    stop();
  }
}
async function atDoor(p) {
  for (let i = 0; i < 38; i++) await step(p, "west");
  const portal = maps.get(city).portals.find((p) => p.id === "west");
  assert.equal(p.state.self.x, portal.x + portal.width);
  assert.equal(onPortal(p.state.self, portal), false);
}
async function inspect(runtime, expected) {
  const observed = (await runtime.stats()).world;
  assert.equal(observed.sessions, expected);
  assert.ok(Object.values(observed.activeByMap).every((count) => count <= 25));
  return observed;
}

for (let attempt = 1; attempt <= 2; attempt++) {
  await run(
    "C01",
    async (server, add) => {
      const crowd = [];
      for (let i = 0; i < 24; i++)
        crowd.push(await add("Lotação Rota " + (i + 1)));
      await steer(crowd, "west", (p) => p.state?.map === west);
      const first = await add("Concorrente Um");
      const second = await add("Concorrente Dois");
      await Promise.all([atDoor(first), atDoor(second)]);
      for (const p of [first, second]) {
        p.direction = "west";
        p.control();
      }
      await until(
        () =>
          [first, second].filter((p) => p.state?.map === west).length === 1 &&
          [first, second].some((p) =>
            p.events.some((event) => event.code === "FULL"),
          ),
        "Uma vaga disputada",
      );
      const world = await inspect(server, 26);
      assert.equal(world.activeByMap[west], 25);
      assert.equal(world.activeByMap[city], 1);
      return {
        destination: 25,
        origin: 1,
        reserved: world.reserved,
        fullRejected: true,
      };
    },
    attempt,
  );

  await run(
    "C02",
    async (server, add) => {
      const a = await add("Oeste Concorrente");
      const b = await add("Leste Concorrente");
      await Promise.all([
        steer([a], "west", (p) => p.state?.map === west),
        steer([b], "east", (p) => p.state?.map === east),
      ]);
      assert.equal((await inspect(server, 2)).transfers, 2);
      return { maps: [a.state.map, b.state.map], transfers: 2 };
    },
    attempt,
  );

  await run(
    "C03-C10-D03-TRN-016",
    async (server, add) => {
      const a = await add("Comando Repetido", true);
      await atDoor(a);
      a.direction = "west";
      a.control();
      const command = {
        v: 1,
        type: "move",
        map: city,
        seq: a.seq,
        direction: "west",
        run: false,
      };
      await until(() => a.offer, "Uma oferta");
      for (let i = 0; i < 3; i++) a.send(command);
      await sleep(100);
      assert.equal(a.offers, 1);
      assert.equal((await inspect(server, 1)).reserved, 1);
      const id = a.state.self.id;
      await a.confirmTransfer();
      await until(() => a.state?.map === west, "Destino confirmado");
      const stable = { x: a.state.self.x, y: a.state.self.y };
      a.send(command);
      await sleep(200);
      assert.deepEqual({ x: a.state.self.x, y: a.state.self.y }, stable);
      assert.equal(a.state.self.id, id);
      const world = await inspect(server, 1);
      assert.equal(world.transfers, 1);
      assert.equal(world.reserved, 0);
      return {
        offers: a.offers,
        oldCommandWithoutEffect: true,
        transfers: world.transfers,
      };
    },
    attempt,
  );

  await run(
    "C04",
    async (server, add) => {
      const inRoute = await add("Saída Concorrente");
      await steer([inRoute], "west", (p) => p.state?.map === west);
      await step(inRoute, "west");
      await step(inRoute, "west");
      const fromCity = await add("Entrada Concorrente");
      await atDoor(fromCity);
      for (const p of [fromCity, inRoute]) {
        p.direction = "west";
        p.control();
      }
      await until(
        () => fromCity.state?.map === west && inRoute.state?.map === city,
        "Entradas opostas",
      );
      const world = await inspect(server, 2);
      assert.equal(world.reserved, 0);
      return {
        destination: world.activeByMap[west],
        origin: world.activeByMap[city],
        transfers: world.transfers,
      };
    },
    attempt,
  );

  await run(
    "C05-C06-D03-TRN-017",
    async (server, add) => {
      const a = await add("Queda no Portal", true);
      const self = { ...a.state.self };
      await atDoor(a);
      a.direction = "west";
      a.control();
      await until(() => a.offer, "Reserva antes da queda");
      assert.equal((await inspect(server, 1)).reserved, 1);
      void a.room.leave(false);
      await until(
        () => a.reconnected === 1 && a.state?.full,
        "Reconexão da origem",
      );
      const source = await inspect(server, 1);
      assert.equal(source.reserved, 0);
      assert.equal(a.state.map, city);
      assert.equal(a.state.self.id, self.id);
      assert.deepEqual(a.state.self.appearance, self.appearance);
      assert.equal(a.state.self.canRun, self.canRun);
      for (let i = 0; i < 4; i++) await step(a, "east");
      a.offer = null;
      await steer([a], "west", (p) => !!p.offer);
      await a.confirmTransfer();
      await until(
        () => a.state?.map === west,
        "Confirmação antes da queda do destino",
      );
      const before = { x: a.state.self.x, y: a.state.self.y };
      void a.room.leave(false);
      await until(
        () => a.reconnected === 2 && a.state?.full,
        "Reconexão do destino",
      );
      assert.equal(a.state.map, west);
      assert.deepEqual({ x: a.state.self.x, y: a.state.self.y }, before);
      assert.deepEqual(a.state.self.appearance, self.appearance);
      assert.equal((await inspect(server, 1)).reserved, 0);
      return {
        recoveredOrigin: true,
        recoveredCommittedDestination: true,
        appearancePreserved: true,
        permissionPreserved: true,
      };
    },
    attempt,
  );
}

await run("C08-C09-C11", async (server, add) => {
  const a = await add("Reserva Expirada", true);
  await steer([a], "west", (p) => !!p.offer);
  const started = performance.now();
  await until(
    () => a.events.some((e) => e.code === "TRANSFER"),
    "Reserva nativa sem consumo expirada",
    10000,
  );
  assert.equal((await inspect(server, 1)).reserved, 0);
  assert.equal(a.state.map, city);
  const waitMs = performance.now() - started;
  for (let i = 0; i < 4; i++) await step(a, "east");
  a.offer = null;
  await steer([a], "west", (p) => !!p.offer);
  await a.close();
  await sleep(100);
  const world = await inspect(server, 0);
  assert.equal(world.reserved, 0);
  return {
    expirationMs: waitMs,
    voluntaryLeaveDuringTransfer: true,
    applicationReservations: world.reserved,
  };
});

await run("D03-TRN-011", async (server, add) => {
  const a = await add("Portal Distante");
  const options = [
    { v: 1, type: "transfer", map: west },
    { v: 1, type: "transfer", map: "portal-inexistente" },
    { v: 1, type: "move", map: east, seq: 1, direction: "west", run: false },
  ];
  for (const command of options) a.send(command);
  await sleep(200);
  assert.equal(a.state.self.x, 520);
  assert.equal(a.state.map, city);
  assert.equal((await inspect(server, 1)).reserved, 0);
  await atDoor(a);
  a.send({ v: 1, type: "transfer", map: west });
  await sleep(200);
  assert.equal(a.state.self.x, 368);
  assert.equal(a.state.map, city);
  assert.equal((await inspect(server, 1)).reserved, 0);
  await steer([a], "west", (p) => p.state?.map === west);
  return {
    distant: true,
    immediatelyOutside: true,
    invalidRequestTypes: options.length,
    validControlTransfer: true,
  };
});

await run("D03-REC-005", async (server, add) => {
  const a = await add("Sessão Própria A");
  const b = await add("Sessão Própria B");
  const base = { x: b.state.self.x, y: b.state.self.y };
  a.send({
    v: 1,
    type: "move",
    map: city,
    seq: 1,
    direction: "north",
    run: false,
    id: b.state.self.id,
  });
  await sleep(250);
  assert.deepEqual({ x: b.state.self.x, y: b.state.self.y }, base);
  assert.equal(a.state.self.x, 520);
  assert.equal(a.state.self.y, 392);
  assert.notEqual(a.state.self.id, b.state.self.id);
  for (const state of [a.state, b.state])
    assert.doesNotMatch(
      JSON.stringify(state),
      /reconnectionToken|reservationToken|sessionId/,
    );
  const token = b.room.reconnectionToken;
  await b.close();
  await assert.rejects(new Client(server.realtime).reconnect(token));
  assert.equal((await inspect(server, 1)).activeByMap[city], 1);
  return {
    rejectedImpersonation: true,
    stateUnchanged: true,
    noCredentialInState: true,
    nativeCredentialRevoked: true,
    bearer: true,
  };
});

await run("D03-AOI-008", async (server, add) => {
  const outsider = await add("Observador Cidade");
  const samples = [];
  for (const [map, align] of [
    ["starter-home", 456],
    ["recovery-center", 520],
    ["workshop", 584],
  ]) {
    const a = await add("Interior Pessoa A");
    const b = await add("Interior Pessoa B");
    await Promise.all(
      [a, b].map(async (p) => {
        for (let i = 0; i < Math.abs(align - 520) / 4; i++)
          await step(p, align < 520 ? "west" : "east");
        await steer([p], "north", (q) => q.state?.map === map);
      }),
    );
    const full = async (p) => {
      await sleep(550);
      const previous = p.state.rev;
      p.send({ v: 1, type: "sync" });
      return until(
        () => p.lastFull?.rev > previous && p.lastFull,
        "Snapshot completo após sync",
      );
    };
    const first = await full(a);
    const second = await full(b);
    const outside = await full(outsider);
    assert.deepEqual(
      first.up.map((p) => p.id),
      [second.self.id],
    );
    assert.deepEqual(
      second.up.map((p) => p.id),
      [first.self.id],
    );
    assert.equal(outside.up.length, 0);
    assert.equal(first.connected, 2);
    assert.ok(fits(maps.get(map), first.self));
    await step(a, "north");
    const later = await full(b);
    assert.deepEqual(
      later.up.map((p) => p.id),
      [first.self.id],
    );
    assert.ok(
      Math.hypot(later.up[0].x - later.self.x, later.up[0].y - later.self.y) <=
        384,
    );
    samples.push({
      map,
      bounds: maps.get(map).bounds,
      distancePx: Math.hypot(
        later.up[0].x - later.self.x,
        later.up[0].y - later.self.y,
      ),
      interiorRemote: 1,
      outsideRemote: 0,
    });
    await a.close();
    await b.close();
  }
  await outsider.close();
  return { interiors: samples };
});

await run("C07", async (server, add) => {
  const player = await add("Destino Indisponível", true);
  await steer([player], "west", (p) => !!p.offer);
  const native = player.offer.seat;
  const roomId = native.room?.roomId ?? native.roomId;
  assert.ok(roomId);
  assert.deepEqual(await server.retireTestRoom(roomId), { retired: true });
  await assert.rejects(player.confirmTransfer());
  await until(
    () => player.events.some((event) => event.code === "TRANSFER"),
    "Compensação após perda do destino",
    12000,
  );
  const state = await inspect(server, 1);
  assert.equal(state.reserved, 0);
  assert.equal(state.activeByMap[city], 1);
  assert.equal(state.activeByMap[west], 0);
  assert.equal(player.state.map, city);
  return {
    forcedDestinationUnavailable: true,
    destinationOnDemand: false,
    originSurvived: true,
    reservations: state.reserved,
  };
});

await run("C12", async (server, add) => {
  const player = await add("Retomada Disputada");
  const credential = player.room.reconnectionToken;
  player.room.reconnection.enabled = false;
  await player.room.leave(false);
  await sleep(120);
  assert.equal((await inspect(server, 1)).offline, 1);
  const attempts = await Promise.allSettled(
    Array.from({ length: 2 }, () =>
      new Client(server.realtime).reconnect(credential),
    ),
  );
  const accepted = attempts.filter((entry) => entry.status === "fulfilled");
  try {
    assert.equal(accepted.length, 1);
    const now = await inspect(server, 1);
    assert.equal(now.activeByMap[city], 1);
    assert.equal(now.resumed, 1);
    return {
      attempts: attempts.length,
      accepted: accepted.length,
      active: now.activeByMap[city],
      resumptionCount: now.resumed,
    };
  } finally {
    await Promise.all(accepted.map(({ value }) => value.leave()));
  }
});

await run("D03-COL-009", async (_server, add) => {
  const player = await add("Canto Sintético");
  const map = maps.get(city);
  const directions = ["north", "south", "east", "west"];
  const queue = [{ self: player.state.self, path: [] }];
  const key = (p) => p.x + ":" + p.y;
  const seen = new Set([key(queue[0].self)]);
  const follow = (self, direction) => {
    const copy = { ...self };
    advanceMovement(copy, { direction, run: false }, 0.05, map, {
      canRun: false,
    });
    return copy;
  };
  let found;
  for (let i = 0; i < queue.length; i++) {
    const { self, path } = queue[i];
    const results = directions.map((direction) => ({
      direction,
      next: follow(self, direction),
    }));
    const blocked = results.filter(({ next }) => key(next) === key(self));
    const vertical = blocked.find(
      ({ direction }) => direction === "north" || direction === "south",
    );
    const horizontal = blocked.find(
      ({ direction }) => direction === "east" || direction === "west",
    );
    const departure = results.find(
      ({ next }) =>
        key(next) !== key(self) &&
        !map.portals.some((portal) => onPortal(next, portal)),
    );
    if (
      vertical &&
      horizontal &&
      departure &&
      self.x > 32 &&
      self.y > 32 &&
      self.x < map.bounds.width - 32 &&
      self.y < map.bounds.height - 32
    ) {
      found = {
        self,
        path,
        vertical: vertical.direction,
        horizontal: horizontal.direction,
        departure: departure.direction,
      };
      break;
    }
    for (const { direction, next } of results) {
      if (
        seen.has(key(next)) ||
        map.portals.some((portal) => onPortal(next, portal))
      )
        continue;
      seen.add(key(next));
      queue.push({ self: next, path: [...path, direction] });
    }
  }
  assert.ok(found, "Canto real alcançável");
  let expected = player.state.self;
  async function compare(direction) {
    expected = follow(expected, direction);
    await step(player, direction);
    assert.equal(key(player.state.self), key(expected));
    assert.ok(fits(map, player.state.self));
    return { direction, x: expected.x, y: expected.y };
  }
  for (const direction of found.path) await compare(direction);
  const contacts = [];
  for (const direction of [
    found.vertical,
    found.horizontal,
    found.vertical,
    found.horizontal,
    found.departure,
  ])
    contacts.push(await compare(direction));
  assert.notEqual(key(expected), key(found.self));
  const beforeDiagonal = player.state.self;
  player.send({
    v: 1,
    type: "move",
    map: city,
    seq: player.seq + 1,
    direction: "northwest",
    run: false,
  });
  await sleep(170);
  assert.equal(key(beforeDiagonal), key(player.state.self));
  return {
    map: city,
    corner: { x: found.self.x, y: found.self.y },
    approachInputs: found.path.length,
    contacts,
    diagonalRejected: true,
    maximumPositionDeviationPx: 0,
    penetratingSamples: 0,
  };
});

console.log(
  JSON.stringify(
    results.map(({ id, repetition, pass, error }) => ({
      id,
      repetition,
      pass,
      error,
    })),
  ),
);
if (results.some((result) => !result.pass)) process.exitCode = 1;
