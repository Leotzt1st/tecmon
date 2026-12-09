import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  directions,
  fits,
  onPortal,
  validateMap,
  type Direction,
  type MapId,
} from "../../packages/world-engine/src/map.js";
import {
  enterWorld,
  exitWorld,
  forceCanvas,
  leaveCity,
  move,
  returnCity,
  sceneCanvas,
  serveWorld,
} from "./world-helpers.js";

const city = "eldoria-starter-town";
const route = "eldoria-route-01";
const home = "starter-home";
const screenshots = process.env.D02F_SCREENSHOTS;
let app: Awaited<ReturnType<typeof serveWorld>>;
test.beforeAll(async () => {
  app = await serveWorld();
  if (screenshots) await mkdir(screenshots, { recursive: true });
});
test.afterAll(async () => app?.close());
async function shot(page: Page, name: string) {
  if (screenshots)
    await page.screenshot({ path: join(screenshots, name + ".png") });
}
const sample = (page: Page) =>
  page.evaluate(() => window.tecmonD02Harness.sample());
const art = (page: Page) => page.evaluate(() => window.tecmonD02Harness.art());
const step = (page: Page, frames: number, delta = 50) =>
  page.evaluate(
    ([n, d]) => window.tecmonD02Harness.advance(n, d),
    [frames, delta],
  );
const pose = (page: Page, x: number, y: number, facing: Direction) =>
  page.evaluate(
    ({ x, y, facing }) => window.tecmonD02Harness.pose(x, y, facing),
    { x, y, facing },
  );
const zone = async (id: MapId) =>
  validateMap(
    JSON.parse(await readFile("game-data/maps/" + id + ".json", "utf8")),
    id,
  );
async function start(page: Page, renderer: "WebGL" | "Canvas") {
  if (renderer === "Canvas") await forceCanvas(page);
  await page.goto(app.url);
  await enterWorld(page);
  await expect(page.getByText(renderer, { exact: true })).toBeVisible();
}

const input = {
  north: { dx: 0, dy: -1, key: "ArrowUp", away: "ArrowDown" },
  south: { dx: 0, dy: 1, key: "ArrowDown", away: "ArrowUp" },
  east: { dx: 1, dy: 0, key: "ArrowRight", away: "ArrowLeft" },
  west: { dx: -1, dy: 0, key: "ArrowLeft", away: "ArrowRight" },
} as const;

for (const renderer of ["WebGL", "Canvas"] as const) {
  test("D02-ANI-001..008 idle e caminhada " + renderer, async ({ page }) => {
    if (renderer === "Canvas") await forceCanvas(page);
    await page.goto(app.url);
    await page.getByRole("button", { name: "Iniciar", exact: true }).click();
    for (const label of [
      "Aparência base",
      "Tom de pele",
      "Estilo de cabelo",
      "Cor do cabelo",
      "Roupa",
      "Cor da roupa",
    ])
      await page
        .getByRole("combobox", { name: label, exact: true })
        .selectOption(renderer === "WebGL" ? "1" : "2");
    await page.getByRole("button", { name: "Confirmar aparência" }).click();
    await expect(sceneCanvas(page)).toBeVisible();
    const initial = (await sample(page)).appearance;
    const frames = [];
    for (const [row, facing] of directions.entries()) {
      await pose(page, 520, 448, facing);
      const idle = (await art(page)).frame;
      expect(idle).toBe(row * 9);
      await shot(page, "idle-" + renderer + "-" + facing);
      const seen = new Set<number>();
      await page.keyboard.down(input[facing].key);
      for (let n = 0; n < 15; n++) {
        await step(page, 1);
        const frame = (await art(page)).frame;
        expect(frame).toBeGreaterThan(row * 9);
        expect(frame).toBeLessThanOrEqual(row * 9 + 4);
        seen.add(frame);
        if (n === 6) await shot(page, "walk-" + renderer + "-" + facing);
      }
      await page.keyboard.up(input[facing].key);
      await step(page, 1);
      expect((await art(page)).frame).toBe(idle);
      expect((await sample(page)).appearance).toEqual(initial);
      expect(seen.size).toBe(4);
      frames.push({ facing, idle, walk: [...seen], initial });
    }
    console.log("D02F_ANIMATION", renderer, JSON.stringify(frames));
    await exitWorld(page);
  });

  test(
    "D02-DEP-004 ordenação real em múltiplos mapas " + renderer,
    async ({ page }) => {
      await start(page, renderer);
      const result = [];
      const groups = [
        { map: city, frames: [8, 12, 18] },
        { map: route, frames: [11] },
        { map: home, frames: [22, 23] },
      ] as const;
      for (const { map, frames } of groups) {
        if (map !== city) {
          await pose(page, 520, 392, "south");
          await leaveCity(page, map);
        }
        const def = await zone(map);
        for (const frame of frames) {
          const item = def.objects.find((object) => object.tile === frame);
          expect(item).toBeDefined();
          if (!item) throw Error("Objeto de prova ausente");
          const ordering = [];
          for (const offset of [-20, 20]) {
            const y = item.y + offset;
            const x = [0, 16, -16, 32, -32]
              .map((dx) => item.x + dx)
              .find(
                (x) =>
                  fits(def, { x, y }) &&
                  !def.portals.some((portal) => onPortal({ x, y }, portal)),
              );
            if (x === undefined)
              throw Error(
                "Posição válida não encontrada no mapa " +
                  map +
                  " para " +
                  frame,
              );
            await pose(page, x, y, offset < 0 ? "south" : "north");
            const drawing = await art(page);
            const object = drawing.objects.find(
              (o) =>
                o.x === item.x && o.y === item.y && o.frame === String(frame),
            );
            expect(object).toBeDefined();
            expect(
              drawing.layers.find((x) => x.name === "Overhead")!.order,
            ).toBeGreaterThan(drawing.player);
            expect(
              drawing.layers.find((x) => x.name === "DecorationBelow")!.order,
            ).toBeLessThan(drawing.player);
            const value = drawing.player - object!.order;
            expect(Math.sign(value)).toBe(Math.sign(offset));
            ordering.push({
              x,
              y,
              player: drawing.player,
              object: object!.order,
            });
            if (frame === 8 || frame === 22)
              await shot(
                page,
                "depth-" + renderer + "-" + frame + "-" + offset,
              );
          }
          result.push({
            map,
            frame,
            object: { x: item.x, y: item.y },
            ordering,
          });
        }
        if (map !== city) {
          const spawn = def.spawns.find((point) => point.id === "entry")!;
          await pose(page, spawn.x, spawn.y, spawn.facing);
          await returnCity(page, map);
        }
      }
      console.log("D02F_DEPTH", renderer, JSON.stringify(result));
      await exitWorld(page);
    },
  );

  test(
    "D02-ART-005 atlas e múltiplas escalas " + renderer,
    async ({ page }) => {
      await start(page, renderer);
      const result = [];
      const atlas = await page.evaluate(async () => {
        const bitmap = await createImageBitmap(
          await (await fetch("/art/world-atlas.png")).blob(),
        );
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        let mismatch = 0,
          checked = 0,
          transparent = 0;
        for (let i = 0; i < 32; i++)
          for (let y = 0; y < 18; y++)
            for (let x = 0; x < 18; x++) {
              if (x > 0 && x < 17 && y > 0 && y < 17) continue;
              const px = (i % 8) * 18,
                py = Math.floor(i / 8) * 18;
              const a = ((py + y) * canvas.width + px + x) * 4;
              const b =
                ((py + Math.min(16, Math.max(1, y))) * canvas.width +
                  px +
                  Math.min(16, Math.max(1, x))) *
                4;
              if (!data[a + 3]) transparent++;
              if ([0, 1, 2, 3].some((n) => data[a + n] !== data[b + n]))
                mismatch++;
              checked++;
            }
        return { mismatch, transparent, checked };
      });
      expect(atlas.mismatch).toBe(0);
      expect(atlas.transparent).toBeGreaterThan(0);
      for (const width of [1280, 927, 394]) {
        await page.setViewportSize({ width, height: 760 });
        await pose(page, 520, 420, "west");
        const before = (await sample(page)).cameras!.x;
        await move(page, "ArrowLeft", 14);
        expect((await sample(page)).cameras!.x).toBeLessThan(before);
        const box = await sceneCanvas(page).boundingBox();
        expect(box!.width).toBeGreaterThan(0);
        await shot(page, "atlas-" + renderer + "-" + width);
        result.push({ width, canvas: box!.width, ratio: box!.width / 480 });
      }
      await pose(page, 520, 392, "west");
      await leaveCity(page, route);
      await shot(page, "atlas-" + renderer + "-transition");
      console.log("D02F_ATLAS", renderer, JSON.stringify({ atlas, result }));
      await exitWorld(page);
    },
  );

  test(
    "D02-ENV-006 e 007 efeitos reais, limpeza e modo econômico " + renderer,
    async ({ page }) => {
      await start(page, renderer);
      await leaveCity(page, route);
      const values = [];
      for (const effect of [
        { kind: "water", x: 632, y: 392 },
        { kind: "leaf", x: 296, y: 352 },
      ] as const) {
        await pose(page, effect.x, effect.y, "east");
        const before = (await art(page)).effects.find(
          (x) => x.kind === effect.kind && x.visible,
        );
        expect(before?.texture).toBe("world-light");
        await step(page, 18);
        const after = (await art(page)).effects.find(
          (x) => x.kind === effect.kind && x.visible,
        );
        expect(after?.x).not.toBe(before?.x);
        expect(after?.alpha).not.toBe(before?.alpha);
        expect((await art(page)).effects.length).toBe(3);
        await shot(page, "environment-" + renderer + "-" + effect.kind);
        values.push({ kind: effect.kind, before, after });
      }
      const before = await sample(page);
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Exploração pausada" });
      const frozen = await sample(page);
      await dialog
        .getByRole("combobox", { name: "Perfil gráfico", exact: true })
        .selectOption("economy");
      await expect
        .poll(async () => (await sample(page)).profile)
        .toBe("economy");
      expect((await sample(page)).position).toEqual(frozen.position);
      expect((await sample(page)).minute).toBe(frozen.minute);
      expect((await sample(page)).appearance).toEqual(before.appearance);
      expect((await art(page)).effects.every((x) => !x.visible)).toBe(true);
      await expect(sceneCanvas(page)).toHaveCount(1);
      await dialog
        .getByRole("button", { name: "Continuar exploração" })
        .click();
      await pose(page, 120, 392, "east");
      const x = (await sample(page)).position!.x;
      await move(page, "ArrowRight", 5);
      const dx = (await sample(page)).position!.x - x;
      expect(dx).toBeGreaterThanOrEqual(19);
      expect(dx).toBeLessThan(27);
      await pose(page, 120, 392, "west");
      await returnCity(page, route);
      await page.evaluate(() => window.tecmonD02Harness.hour(21));
      await expect(page.getByTestId("world-clock")).toContainText("Noite");
      expect(
        (await art(page)).effects.filter((x) => x.kind === "water").length,
      ).toBe(0);
      await exitWorld(page);
      expect(await sample(page)).toMatchObject({
        scenes: 0,
        effects: 0,
        worldTextures: 0,
        timers: 0,
      });
      await page.reload();
      await page.getByRole("button", { name: "Configurações" }).click();
      await expect(
        page.getByRole("combobox", { name: "Perfil gráfico", exact: true }),
      ).toHaveValue("economy");
      await page
        .getByRole("combobox", { name: "Perfil gráfico", exact: true })
        .selectOption("normal");
      await page.getByLabel("Reduzir animações", { exact: true }).check();
      await page.getByRole("button", { name: "Fechar", exact: true }).click();
      await enterWorld(page);
      await leaveCity(page, route);
      await pose(page, 296, 352, "east");
      expect((await art(page)).effects.every((x) => !x.visible)).toBe(true);
      await exitWorld(page);
      console.log(
        "D02F_ENV_PROFILE",
        renderer,
        JSON.stringify({
          values,
          dx,
          positionUnchanged: true,
          clockUnchangedInPause: true,
        }),
      );
    },
  );
}

const cosmetics = { normal: "normal", economy: "economy" } as const;
const collisionCases = [
  ["001", home, 11, "parede"],
  ["002", city, 8, "árvore"],
  ["003", city, 12, "cerca"],
  ["004", route, 5, "água"],
  ["005", route, 11, "rocha"],
  ["006", city, 16, "construção"],
  ["007", home, 23, "mesa"],
] as const;

for (const [id, map, tile, label] of collisionCases) {
  test("D02-COL-" + id + " " + label, async ({ page }) => {
    await start(page, "Canvas");
    if (map !== city) await leaveCity(page, map);
    const def = await zone(map);
    const candidate = def.collision.flatMap((code, i) => {
      if (code !== tile) return [];
      const column = i % def.columns,
        row = Math.floor(i / def.columns);
      const border =
        !row || !column || row === def.rows - 1 || column === def.columns - 1;
      if ((label === "rocha" && border) || (label === "parede" && !border))
        return [];
      const x = column * 16 + 8,
        y = row * 16 + 8;
      return directions.flatMap((direction) => {
        const { dx, dy } = input[direction];
        const start = { x: x - dx * 29, y: y - dy * 29 };
        const end = { x: start.x - dx * 12, y: start.y - dy * 12 };
        const points = Array.from({ length: 17 }, (_, n) => ({
          x: start.x + n * dx,
          y: start.y + n * dy,
        }));
        if (
          fits(def, start) &&
          fits(def, end) &&
          points.every(
            (p) => fits(def, p) && !def.portals.some((q) => onPortal(p, q)),
          )
        )
          return [{ x, y, start, direction }];
        return [];
      });
    })[0];
    expect(candidate).toBeDefined();
    const { x, y, start: p, direction } = candidate!;
    const k = input[direction];
    const results = [];
    for (const mode of ["normal", "economy"] as const) {
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Exploração pausada" });
      await dialog
        .getByRole("combobox", { name: "Perfil gráfico", exact: true })
        .selectOption(cosmetics[mode]);
      await dialog
        .getByRole("button", { name: "Continuar exploração" })
        .click();
      await pose(page, p.x, p.y, direction);
      await page.evaluate(() => window.tecmonD02Harness.permission(true));
      if (mode === "economy") await page.keyboard.down("Shift");
      await page.keyboard.down(k.key);
      await step(page, 25, mode === "economy" ? 750 : 50);
      const contact = (await sample(page)).position!;
      await step(page, 8, 750);
      const held = (await sample(page)).position!;
      await page.keyboard.up(k.key);
      await page.keyboard.up("Shift");
      expect(fits(def, held)).toBe(true);
      expect(Math.hypot(held.x - x, held.y - y)).toBeGreaterThanOrEqual(10);
      expect(Math.hypot(held.x - x, held.y - y)).toBeLessThan(17);
      expect(fits(def, contact)).toBe(true);
      // Real browser frames can consume the last fraction of a collision substep.
      expect(
        Math.hypot(held.x - contact.x, held.y - contact.y),
      ).toBeLessThanOrEqual(2.01);
      await shot(page, "collision-" + id + "-" + mode);
      await move(page, k.away, 4);
      const retreat = (await sample(page)).position!;
      expect(Math.hypot(retreat.x - x, retreat.y - y)).toBeGreaterThan(22);
      expect(fits(def, retreat)).toBe(true);
      results.push({
        mode,
        profile: (await sample(page)).profile,
        contact,
        retreat,
      });
    }
    console.log(
      "D02F_COLLISION",
      id,
      JSON.stringify({ map, x, y, direction, start: p, results }),
    );
    await exitWorld(page);
  });
}

test("D02-COL-010 canto, mudanças de eixo e afastamento", async ({ page }) => {
  await start(page, "Canvas");
  const def = await zone(city);
  const tree = def.objects.find(
    (o) =>
      o.tile === 8 &&
      [14, 28].every((dx) =>
        [4, 14].every((dy) => fits(def, { x: o.x + dx, y: o.y + dy })),
      ) &&
      fits(def, { x: o.x, y: o.y + 14 }),
  )!;
  expect(tree).toBeDefined();
  await pose(page, tree.x + 28, tree.y + 4, "west");
  await move(page, "ArrowLeft", 20);
  const face = (await sample(page)).position!;
  expect(face.x - tree.x).toBeLessThan(15);
  expect(face.x - tree.x).toBeGreaterThanOrEqual(12);
  await move(page, "ArrowDown", 4);
  const side = (await sample(page)).position!;
  expect(side.x).toBe(face.x);
  expect(side.y).toBeGreaterThan(tree.y + 11);
  await move(page, "ArrowLeft", 4);
  const around = (await sample(page)).position!;
  expect(around.y).toBe(side.y);
  expect(around.x).toBeLessThan(side.x - 13);
  expect(fits(def, around)).toBe(true);
  console.log("D02F_CORNER", JSON.stringify({ tree, face, side, around }));
  await exitWorld(page);
});

test("D02-INT-003 limite, direção e transição", async ({ page }) => {
  await start(page, "Canvas");
  const { x, y } = (await zone(city)).interactions[0];
  const text = page.getByText(/Praça de Alvorada/);
  for (const [distance, facing, expected] of [
    [21, "east", true],
    [22, "east", true],
    [23, "east", false],
    [21, "west", false],
  ] as const) {
    await pose(page, x - distance, y, facing);
    await page.keyboard.press("KeyE");
    if (expected) {
      await expect(text).toHaveCount(1);
      await page.getByRole("button", { name: "Fechar mensagem" }).click();
    } else await expect(text).toHaveCount(0);
  }
  await page.route("**/eldoria-route-01.json*", async (request) => {
    await new Promise((done) => setTimeout(done, 350));
    await request.continue();
  });
  await pose(page, 520, 392, "west");
  await move(page, "ArrowLeft", 45);
  await expect(page.getByText("Carregando mapa…")).toBeVisible();
  await page.keyboard.press("KeyE");
  await expect(text).toHaveCount(0);
  await expect(page.getByText("Carregando mapa…")).toHaveCount(0);
  console.log(
    "D02F_RANGE",
    JSON.stringify({
      x,
      y,
      ranges: [21, 22, 23],
      reverse: true,
      whileLoading: true,
    }),
  );
  await exitWorld(page);
});

test("D02-INT-004 teclado repetido e toque rápido sem duplicação", async ({
  browser,
}) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  try {
    await start(page, "Canvas");
    const { x, y } = (await zone(city)).interactions[0];
    const text = page.getByText(/Praça de Alvorada/);
    await pose(page, x - 21, y, "east");
    const cdp = await context.newCDPSession(page);
    for (let run = 0; run < 6; run++) {
      await page.keyboard.down("KeyE");
      for (let n = 0; n < 4; n++) await page.keyboard.down("KeyE");
      await page.keyboard.up("KeyE");
      await expect(text).toHaveCount(1);
      const interact = page.getByRole("button", {
        name: "Interagir",
        exact: true,
      });
      await interact.tap();
      await interact.tap();
      await expect(text).toHaveCount(1);
      await page.getByRole("button", { name: "Fechar mensagem" }).tap();
      await expect(text).toHaveCount(0);
      if (run === 1 || run === 5) {
        await cdp.send("HeapProfiler.collectGarbage");
        console.log(
          "D02F_INTERACT_LISTENERS",
          run,
          JSON.stringify(await cdp.send("Memory.getDOMCounters")),
        );
      }
    }
    await exitWorld(page);
  } finally {
    await context.close();
  }
});

test("D02-MOB-001 002 004 005 008 direções, toque, blur, resize e portal", async ({
  browser,
}) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  try {
    await start(page, "Canvas");
    const cdp = await context.newCDPSession(page);
    async function begin(name: string) {
      const button = page.getByRole("button", { name, exact: true });
      await button.scrollIntoViewIfNeeded();
      const b = (await button.boundingBox())!;
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }],
      });
    }
    const directionsToCheck = [
      ["Subir", "y", -1],
      ["Descer", "y", 1],
      ["Esquerda", "x", -1],
    ] as const;
    const displacements = [];
    for (const [name, axis, sign] of directionsToCheck) {
      await pose(page, 520, 420, "south");
      await begin(name);
      const before = (await sample(page)).position!;
      await step(page, 5);
      const moving = (await sample(page)).position!;
      expect((moving[axis] - before[axis]) * sign).toBeGreaterThan(12);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchCancel",
        touchPoints: [],
      });
      const ended = (await sample(page)).position!;
      await step(page, 7);
      expect((await sample(page)).position![axis]).toBe(ended[axis]);
      displacements.push({ name, before, moving, ended });
    }
    await begin("Direita");
    await step(page, 4);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    const frozen = (await sample(page)).position!.x;
    await step(page, 10);
    expect((await sample(page)).position!.x).toBe(frozen);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(sceneCanvas(page)).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    const { x, y } = (await zone(city)).interactions[0];
    await pose(page, x - 21, y, "east");
    await page.getByRole("button", { name: "Interagir", exact: true }).tap();
    await expect(page.getByText(/Praça de Alvorada/)).toBeVisible();
    await shot(page, "mobile-emulated");
    await page.getByRole("button", { name: "Fechar mensagem" }).tap();
    await pose(page, 380, 392, "west");
    await begin("Esquerda");
    await step(page, 10);
    await expect(page.getByTestId("world-map")).toHaveAttribute(
      "data-map",
      route,
    );
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    const afterPortal = (await sample(page)).position!;
    await step(page, 8);
    expect((await sample(page)).position!.x).toBe(afterPortal.x);
    console.log(
      "D02F_MOBILE",
      JSON.stringify({ displacements, frozen, afterPortal }),
    );
    await exitWorld(page);
  } finally {
    await context.close();
  }
});

test("preferência inválida e alteração reversível sem remontar canvas", async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("tecmon.graphics-profile.v1"))
      localStorage.setItem("tecmon.graphics-profile.v1", "outro");
  });
  await start(page, "WebGL");
  const initial = (await sample(page)).profile;
  expect(initial).toBe("normal");
  const id = await sceneCanvas(page).elementHandle();
  const settings = page.getByRole("combobox", {
    name: "Perfil gráfico",
    exact: true,
  });
  const results = [];
  for (const profile of ["economy", "normal"] as const) {
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await settings.selectOption(profile);
    expect((await sample(page)).profile).toBe(profile);
    expect(await id!.evaluate((canvas) => canvas.isConnected)).toBe(true);
    await page.getByRole("button", { name: "Continuar exploração" }).click();
    await expect(
      page.getByRole("heading", { name: "Vila de Alvorada" }),
    ).toBeFocused();
    const result = await page.evaluate(() => {
      const probe = window.tecmonD02Harness;
      return [false, true].map((permission) => {
        probe.pose(520, 440, "east");
        probe.hour(8);
        probe.permission(permission);
        const send = (type: string, code: string) =>
          window.dispatchEvent(new KeyboardEvent(type, { code }));
        send("keydown", "ShiftLeft");
        send("keydown", "ArrowRight");
        probe.advance(5);
        const after = probe.sample();
        send("keyup", "ArrowRight");
        send("keyup", "ShiftLeft");
        return {
          dx: after.position!.x - 520,
          minute: after.minute,
          gait: after.position!.gait,
        };
      });
    });
    expect(result[0].dx).toBeCloseTo(20);
    expect(result[1].dx).toBeCloseTo(32);
    expect(result.map((x) => x.gait)).toEqual(["walk", "run"]);
    results.push(result);
  }
  expect(results[0]).toEqual(results[1]);
  console.log("D02F_MECHANICS", JSON.stringify(results));
  await exitWorld(page);
});
