import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  mapIds,
  startingMap,
  validateGraph,
  validateMap,
  fits,
  blocked,
  type MapId,
} from "../../packages/world-engine/src/map.js";
import {
  advanceMovement,
  clockLabel,
  clockMinute,
  dayPhase,
  MovementKeys,
  walkingOnly,
  type MovementState,
} from "../../packages/world-engine/src/motion.js";
import {
  appearanceFields,
  defaultAppearance,
  validatedAppearance,
} from "../../apps/web/src/game/world/appearance.js";

const raw = (id: MapId) =>
  JSON.parse(
    readFileSync(
      new URL(`../../game-data/maps/${id}.json`, import.meta.url),
      "utf8",
    ),
  );
const town = validateMap(raw(startingMap), startingMap);

test("valida os metadados das 7.200 composições de aparência", () => {
  const compositions = appearanceFields.reduce(
    (variants, { key, options }) =>
      variants.flatMap((item) =>
        options.map((_, index) => ({ ...item, [key]: index })),
      ),
    [defaultAppearance],
  );
  expect(compositions).toHaveLength(7200);
  expect(compositions.map(validatedAppearance)).toEqual(compositions);
});

test("valida seis mapas, travessias bidirecionais e checkpoints", () => {
  expect(() =>
    validateGraph(mapIds.map((id) => validateMap(raw(id), id))),
  ).not.toThrow();
});

test.each([
  ["camada ausente", (input: ReturnType<typeof raw>) => input.layers.pop()],
  [
    "atlas externo",
    (input: ReturnType<typeof raw>) => {
      input.tilesets[0].image = "https://unexpected.invalid/map.png";
    },
  ],
  [
    "mapa sem versão",
    (input: ReturnType<typeof raw>) => {
      input.properties.find(
        (p: { name: string }) => p.name === "mapVersion",
      ).value = 0;
    },
  ],
  [
    "mapa grande",
    (input: ReturnType<typeof raw>) => {
      input.width = 900;
    },
  ],
  [
    "gid fora do atlas",
    (input: ReturnType<typeof raw>) => {
      input.layers[0].data[0] = 999;
    },
  ],
  [
    "portal sem destino",
    (input: ReturnType<typeof raw>) => {
      input.layers.find(
        (l: { name: string }) => l.name === "Portals",
      ).objects[0].properties = [];
    },
  ],
  [
    "spawn fora dos limites",
    (input: ReturnType<typeof raw>) => {
      input.layers.find(
        (l: { name: string }) => l.name === "Spawns",
      ).objects[0].x = -1;
    },
  ],
  [
    "spawn em colisão",
    (input: ReturnType<typeof raw>) => {
      input.layers.find(
        (l: { name: string }) => l.name === "Spawns",
      ).objects[0].x = 8;
    },
  ],
  [
    "coordenada não finita",
    (input: ReturnType<typeof raw>) => {
      input.layers.find(
        (l: { name: string }) => l.name === "Lights",
      ).objects[0].x = Infinity;
    },
  ],
  [
    "propriedade sem política",
    (input: ReturnType<typeof raw>) =>
      input.properties.push({
        name: "arbitraryFile",
        type: "string",
        value: "bad.json",
      }),
  ],
])("rejeita conteúdo inválido: %s", (_name, change) => {
  const invalid = raw(startingMap);
  change(invalid);
  expect(() => validateMap(invalid, startingMap)).toThrow(
    startingMap + ".json",
  );
});

test("rejeita grafo sem mapa ou spawn de retorno", () => {
  const maps = mapIds.map((id) => validateMap(raw(id), id));
  expect(() => validateGraph([...maps.slice(0, 5), maps[0]])).toThrow("Grafo");
  const bad = { ...maps[1], spawns: [] };
  expect(() => validateGraph([maps[0], bad, ...maps.slice(2)])).toThrow();
});

test("usa direção mais recente e recupera a anterior ao soltar", () => {
  const keys = new MovementKeys();
  keys.press("left", "west");
  keys.press("up", "north");
  keys.press("left", "west");
  expect(keys.read().direction).toBe("north");
  keys.release("up");
  expect(keys.read().direction).toBe("west");
  keys.press("right", "east");
  expect(keys.read().direction).toBe("east");
  keys.run("Shift");
  expect(keys.read().run).toBe(true);
  keys.clear();
  expect(keys.read()).toEqual({ direction: undefined, run: false });
});

const pos = (): MovementState => ({
  x: 520,
  y: 392,
  facing: "south",
  gait: "idle",
});
test.each([30, 60, 144])(
  "velocidade de caminhada independe do refresh a %i Hz",
  (hz) => {
    const state = pos();
    for (let n = 0; n < hz; n++)
      advanceMovement(
        state,
        { direction: "west", run: true },
        1 / hz,
        town,
        walkingOnly,
      );
    expect(state.x).toBeCloseTo(440);
    expect(state.y).toBe(392);
    expect(state.gait).toBe("walk");
  },
);

test("corrida permanece bloqueada e só acelera com a permissão", () => {
  const slow = pos(),
    fast = pos();
  expect(walkingOnly.canRun).toBe(false);
  advanceMovement(
    slow,
    { direction: "east", run: true },
    0.05,
    town,
    walkingOnly,
  );
  advanceMovement(fast, { direction: "east", run: true }, 0.05, town, {
    canRun: true,
  });
  expect(slow.x - 520).toBeCloseTo(4);
  expect(fast.x - 520).toBeCloseTo(6.4);
  expect(fast.gait).toBe("run");
});

test.each([
  ["north", 8, 28],
  ["south", 8, 36],
  ["west", 28, 8],
  ["east", 36, 8],
] as const)("colisão dos pés bloqueia %s com delta alto", (direction, x, y) => {
  const tileX = direction === "east" ? 3 : direction === "west" ? 0 : 0;
  const tileY = direction === "south" ? 3 : direction === "north" ? 0 : 0;
  const collision = Array<number>(town.columns * town.rows).fill(0);
  collision[tileY * town.columns + tileX] = 1;
  const map = { ...town, collision };
  const state: MovementState = { x, y, facing: direction, gait: "idle" };
  for (let i = 0; i < 20; i++)
    advanceMovement(state, { direction, run: true }, 20, map, { canRun: true });
  expect(fits(map, state)).toBe(true);
  expect(
    direction === "north"
      ? state.y
      : direction === "south"
        ? 64 - state.y
        : direction === "west"
          ? state.x
          : 64 - state.x,
  ).toBeGreaterThan(16);
  expect(blocked(map, NaN, y)).toBe(true);
});

test("perdas de foco não viram salto de delta e relógio cruza meia-noite", () => {
  const state = pos();
  advanceMovement(
    state,
    { direction: "east", run: false },
    30,
    town,
    walkingOnly,
  );
  expect(state.x - 520).toBeCloseTo(4);
  expect(clockMinute(1439.95, 0.1)).toBeCloseTo(0.05);
  expect(clockMinute(480, 0)).toBe(480);
  expect(clockLabel(480.9)).toBe("08:00");
  expect([0, 300, 420, 1020, 1140].map(dayPhase)).toEqual([
    "Noite",
    "Amanhecer",
    "Dia",
    "Entardecer",
    "Noite",
  ]);
});

test("validação das seis categorias rejeita entradas inválidas e preserva escolhas", () => {
  expect(appearanceFields.map(({ options }) => options.length)).toEqual([
    3, 5, 4, 6, 4, 5,
  ]);
  const selected = {
    base: 2,
    skin: 4,
    hair: 3,
    hairColor: 5,
    outfit: 3,
    outfitColor: 4,
  };
  expect(validatedAppearance(selected)).toEqual(selected);
  expect(validatedAppearance({ ...selected, hair: 5 })).toEqual(
    defaultAppearance,
  );
  expect(validatedAppearance({ ...selected, skin: 1.2 })).toEqual(
    defaultAppearance,
  );
});
