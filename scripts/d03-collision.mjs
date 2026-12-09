import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import {
  fits,
  mapIds,
  onPortal,
  validateMap,
} from "../packages/world-engine/src/map.ts";
import { advanceMovement } from "../packages/world-engine/src/motion.ts";
import { actor, isolatedServer, until } from "./d03-harness.mjs";

const city = "eldoria-starter-town",
  route = "eldoria-route-01",
  house = "starter-home";
const vectors = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
const opposites = {
  north: "south",
  south: "north",
  east: "west",
  west: "east",
};
const cases = [
  ["parede", house, 24, 8],
  ["árvore", city, 216, 56],
  ["cerca", city, 136, 456],
  ["água", route, 568, 24],
  ["rocha", route, 200, 360],
  ["construção", city, 440, 248],
  ["móveis", house, 152, 104],
];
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
const out = resolve(".local/d03/evidence/load");
await mkdir(out, { recursive: true });
const server = await isolatedServer();
const results = [];
async function send(a, direction) {
  a.direction = direction;
  a.control();
  const seq = a.seq;
  return until(
    () => a.state?.self.ack === seq && a.state.self,
    "Ack comando " + seq,
    1800,
  );
}
async function enter(a, map) {
  if (map === city) return;
  if (map === house) {
    for (let i = 0; i < 16; i++) await send(a, "west");
    await a.drive("north", 1700);
  } else await a.drive("west", 2800);
  await until(() => a.state?.map === map, "Entrar em " + map);
}
function key(x, y) {
  return x + "," + y;
}
function canFollow(map, x, y, dx, dy) {
  for (let d = 4; d <= 16; d += 4) {
    const point = { x: x + dx * d, y: y + dy * d };
    if (!fits(map, point) || map.portals.some((p) => onPortal(point, p)))
      return false;
  }
  return true;
}
function pathTo(map, start, goal) {
  const q = [{ x: start.x, y: start.y, path: [] }];
  const seen = new Set([key(start.x, start.y)]);
  for (let i = 0; i < q.length; i++) {
    const { x, y, path } = q[i];
    if (x === goal.x && y === goal.y) return path;
    for (const [direction, [dx, dy]] of Object.entries(vectors)) {
      const bx = x + dx * 16,
        by = y + dy * 16;
      const k = key(bx, by);
      if (seen.has(k) || !canFollow(map, x, y, dx, dy)) continue;
      seen.add(k);
      q.push({ x: bx, y: by, path: [...path, direction] });
    }
  }
}
try {
  await Promise.all(
    cases.map(async ([label, id, x, y], i) => {
      let a;
      try {
        a = await actor(server, "Colisão " + (i + 1));
        await enter(a, id);
        const map = maps.get(id);
        const origin = a.state.self;
        const positions = Object.entries(vectors)
          .map(([direction, [dx, dy]]) => {
            const point = { x: x - dx * 16, y: y - dy * 16 };
            return { direction, point, path: pathTo(map, origin, point) };
          })
          .filter((x) => x.path)
          .sort((x, y) => x.path.length - y.path.length);
        assert.ok(positions.length, "Vizinho alcançável");
        const { direction, point, path } = positions[0];
        for (const turn of path)
          for (let tick = 0; tick < 4; tick++) await send(a, turn);
        assert.equal(a.state.self.x, point.x);
        assert.equal(a.state.self.y, point.y);
        const expected = {
          x: point.x,
          y: point.y,
          facing: direction,
          gait: "idle",
        };
        for (let j = 0; j < 8; j++) {
          advanceMovement(expected, { direction, run: false }, 0.05, map, {
            canRun: false,
          });
          await send(a, direction);
        }
        const contact = { ...a.state.self };
        assert.equal(contact.x, expected.x);
        assert.equal(contact.y, expected.y);
        assert.ok(fits(map, contact));
        assert.ok(Math.hypot(contact.x - x, contact.y - y) >= 10);
        for (let j = 0; j < 4; j++) await send(a, opposites[direction]);
        const retreat = a.state.self;
        assert.ok(
          Math.hypot(retreat.x - x, retreat.y - y) >
            Math.hypot(contact.x - x, contact.y - y) + 12,
        );
        results.push({
          label,
          id,
          obstacle: { x, y },
          pathTiles: path.length,
          direction,
          contact: { x: contact.x, y: contact.y },
          retreat: { x: retreat.x, y: retreat.y },
          parity: true,
          pass: true,
        });
      } catch (error) {
        results.push({
          label,
          id,
          obstacle: { x, y },
          error: error.message,
          pass: false,
        });
      } finally {
        await a?.close();
      }
    }),
  );
} finally {
  await server.close();
  await writeFile(
    resolve(out, "collision.json"),
    JSON.stringify(results, null, 2),
  );
}
console.log(JSON.stringify(results));
if (results.some((x) => !x.pass)) process.exitCode = 1;
