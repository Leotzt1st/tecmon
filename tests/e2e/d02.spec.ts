import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import {
  destinations,
  enterWorld,
  exitWorld,
  forceCanvas,
  leaveCity,
  move,
  returnCity,
  sceneCanvas,
  serveWorld,
  worldMap,
} from "./world-helpers.js";

let app: Awaited<ReturnType<typeof serveWorld>>;
const directory = process.env.D02_SCREENSHOTS;
test.beforeAll(async () => {
  app = await serveWorld();
  if (directory) await mkdir(directory, { recursive: true });
});
test.afterAll(async () => {
  await app?.close();
});
async function photo(page: Page, name: string) {
  if (directory)
    await page.screenshot({ path: directory + "/" + name + ".png" });
}

test("menu lazy e personalização com preview e seis categorias", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await page.goto(app.url);
  await expect(page.getByText("Servidor local disponível")).toBeVisible();
  await photo(page, "01-menu");
  expect(
    requests.some((r) =>
      /phaser|bootstrap|world-atlas|game-data\/maps|journey\.tsx/.test(r),
    ),
  ).toBe(false);
  await page.getByRole("button", { name: "Iniciar", exact: true }).click();
  const canvas = page.getByRole("img", { name: /Aparência do treinador/ });
  await expect(canvas).toBeVisible();
  await photo(page, "02-personalizacao");
  const initial = await canvas.evaluate((e: HTMLCanvasElement) =>
    e.toDataURL(),
  );
  await page.getByLabel("Orientação", { exact: true }).selectOption("west");
  await page.getByLabel("Tom de pele").selectOption("1");
  await page.getByLabel("Estilo de cabelo").selectOption("3");
  await page.getByLabel("Cor da roupa").selectOption("3");
  await expect
    .poll(() => canvas.evaluate((e: HTMLCanvasElement) => e.toDataURL()))
    .not.toBe(initial);
  await photo(page, "03-aparencia-variante");
  await page.getByRole("button", { name: "Restaurar padrão" }).click();
  await page.getByLabel("Orientação", { exact: true }).selectOption("south");
  await expect
    .poll(() => canvas.evaluate((e: HTMLCanvasElement) => e.toDataURL()))
    .toBe(initial);
  await page.getByRole("button", { name: "Cancelar" }).click();
  await expect(
    page.getByRole("heading", { name: "TECMON", exact: true }),
  ).toBeVisible();
});

for (const destination of destinations) {
  test(`percurso D02 bidirecional: ${destination}`, async ({ page }) => {
    await forceCanvas(page);
    await page.goto(app.url);
    await enterWorld(page);
    const initialClock = await page.evaluate(
      () => window.tecmonD02Harness.sample().minute,
    );
    await leaveCity(page, destination);
    await photo(page, "mapa-" + destination);
    await returnCity(page, destination);
    expect(
      await page.evaluate(() => window.tecmonD02Harness.sample().minute),
    ).toBeGreaterThan(initialClock!);
    await exitWorld(page);
    const cleanup = await page.evaluate(() => window.tecmonD02Harness.sample());
    expect(cleanup).toMatchObject({
      scenes: 0,
      worldTextures: 0,
      caches: 0,
      controls: 0,
      effects: 0,
    });
  });
}

test("WebGL, corrida bloqueada, noite e fallback visual Canvas", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(app.url);
  await enterWorld(page);
  await expect(page.getByText("WebGL", { exact: true })).toBeVisible();
  expect(
    await sceneCanvas(page).evaluate(
      (canvas: HTMLCanvasElement) => !!canvas.getContext("webgl"),
    ),
  ).toBe(true);
  await expect(page.getByTestId("running-state")).toContainText(
    "Corrida bloqueada",
  );
  await photo(page, "04-cidade-dia-WebGL");
  await page.keyboard.down("Shift");
  await page.keyboard.down("ArrowLeft");
  await page.evaluate(() => window.tecmonD02Harness.advance(2));
  expect(
    await page.evaluate(() => window.tecmonD02Harness.sample().position?.gait),
  ).toBe("walk");
  await page.evaluate(() => window.tecmonD02Harness.permission(true));
  await page.evaluate(() => window.tecmonD02Harness.advance(2));
  expect(
    await page.evaluate(() => window.tecmonD02Harness.sample().position?.gait),
  ).toBe("run");
  await page.keyboard.up("ArrowLeft");
  await page.keyboard.up("Shift");
  const pos = await page.evaluate(
    () => window.tecmonD02Harness.sample().position,
  );
  expect(pos?.facing).toBe("west");
  await page.evaluate(() => {
    window.tecmonD02Harness.permission(false);
    window.tecmonD02Harness.hour(21);
  });
  await expect(page.getByTestId("world-clock")).toContainText("Noite");
  await photo(page, "05-cidade-noite-WebGL");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Exploração pausada" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Continuar exploração" }).click();
  await exitWorld(page);
  await page.getByRole("button", { name: "Configurações" }).click();
  await page.getByLabel("Renderizador").selectOption("canvas");
  await page.getByRole("button", { name: "Fechar" }).click();
  await enterWorld(page);
  await expect(page.getByText("Canvas", { exact: true })).toBeVisible();
  await expect(page.getByTestId("world-clock")).toContainText("Noite");
  await photo(page, "06-cidade-noite-Canvas");
  await exitWorld(page);
});

test("rejeita mapa indisponível e preserva o último mapa válido", async ({
  page,
}) => {
  await forceCanvas(page);
  await page.route("**/eldoria-route-01.json*", (route) => route.abort());
  await page.goto(app.url);
  await enterWorld(page);
  await move(page, "ArrowLeft", 45);
  await expect(page.getByText(/Mapa indisponível/)).toBeVisible();
  await expect(worldMap(page)).toHaveAttribute(
    "data-map",
    "eldoria-starter-town",
  );
  await photo(page, "07-erro-mapa");
  await exitWorld(page);
  await photo(page, "08-volta-ao-menu");
});

test("placa, movimento perto de obstáculos, pausa e teclado", async ({
  page,
}) => {
  await forceCanvas(page);
  await page.goto(app.url);
  await enterWorld(page);
  await move(page, "ArrowRight", 4);
  await move(page, "ArrowUp", 2);
  await page.keyboard.press("KeyE");
  await expect(page.getByText(/Praça de Alvorada/)).toBeVisible();
  await page.getByRole("button", { name: "Fechar mensagem" }).click();
  await expect(page.getByText(/Praça de Alvorada/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  const before = await page.evaluate(
    () => window.tecmonD02Harness.sample().position,
  );
  await move(page, "ArrowRight", 10);
  expect(
    await page.evaluate(() => window.tecmonD02Harness.sample().position),
  ).toEqual(before);
  await page.getByRole("button", { name: "Continuar exploração" }).click();
  await exitWorld(page);
});

test("toque mobile cancela o movimento e mantém área proporcional em rotação", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await forceCanvas(page);
    await page.goto(app.url);
    await enterWorld(page);
    const east = page.getByRole("button", { name: "Direita" });
    const area = await east.boundingBox();
    if (!area) throw new Error("D-pad invisível");
    const client = await context.newCDPSession(page);
    const initial = await page.evaluate(
      () => window.tecmonD02Harness.sample().position?.x,
    );
    await client.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: area.x + 20, y: area.y + 20 }],
    });
    await page.evaluate(() => window.tecmonD02Harness.advance(4));
    await client.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    const stopped = await page.evaluate(
      () => window.tecmonD02Harness.sample().position?.x,
    );
    expect(stopped).toBeGreaterThan(initial!);
    await page.evaluate(() => window.tecmonD02Harness.advance(10));
    expect(
      await page.evaluate(() => window.tecmonD02Harness.sample().position?.x),
    ).toBe(stopped);
    await expect(
      page.getByRole("button", { name: "Corrida", exact: true }),
    ).toHaveAttribute("aria-disabled", "true");
    await photo(page, "09-mobile");
    for (const [width, height] of [
      [844, 390],
      [360, 640],
    ]) {
      await page.setViewportSize({ width, height });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
      const box = await sceneCanvas(page).boundingBox();
      expect(box && box.width / box.height).toBeCloseTo(1.5, 1);
    }
  } finally {
    await context.close();
  }
});
test("teclas nas quatro direções, sem diagonal, câmera e perda de foco", async ({
  page,
}) => {
  await forceCanvas(page);
  await page.goto(app.url);
  await enterWorld(page);
  const probe = () => page.evaluate(() => window.tecmonD02Harness.sample());
  const base = await probe();
  await page.keyboard.down("ArrowLeft");
  await page.keyboard.down("ArrowUp");
  await page.evaluate(() => window.tecmonD02Harness.advance(3));
  const north = await probe();
  expect(north.position!.y).toBeLessThan(base.position!.y);
  expect(Math.abs(north.position!.x - base.position!.x)).toBeLessThan(4);
  await page.keyboard.up("ArrowUp");
  await page.evaluate(() => window.tecmonD02Harness.advance(4));
  expect((await probe()).position!.x).toBeLessThan(north.position!.x - 10);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const paused = await probe();
  await page.evaluate(() => window.tecmonD02Harness.advance(5));
  expect((await probe()).position!.x).toBe(paused.position!.x);
  await page.keyboard.up("ArrowLeft");
  await move(page, "ArrowDown", 4);
  const south = await probe();
  expect(south.position!.y).toBeGreaterThan(paused.position!.y);
  await move(page, "ArrowRight", 4);
  const east = await probe();
  expect(east.position!.x).toBeGreaterThan(south.position!.x);
  expect(east.cameras!.x).toBeGreaterThanOrEqual(240);
  expect(east.cameras!.x).toBeLessThanOrEqual(784);
  await exitWorld(page);
});

test("contexto WebGL perdido retorna ao menu com tempo preservado", async ({
  page,
}) => {
  await page.goto(app.url);
  await enterWorld(page);
  const canvas = sceneCanvas(page);
  expect(
    await canvas.evaluate((node: HTMLCanvasElement) => {
      const ext = node.getContext("webgl")?.getExtension("WEBGL_lose_context");
      ext?.loseContext();
      return !!ext;
    }),
  ).toBe(true);
  await expect(page.getByRole("alert")).toContainText(
    "O contexto WebGL foi perdido",
  );
  await expect(canvas).toHaveCount(0);
  const resources = await page.evaluate(() => window.tecmonD02Harness.sample());
  expect(resources).toMatchObject({
    scenes: 0,
    caches: 0,
    controls: 0,
    worldTextures: 0,
    timers: 0,
  });
  await exitWorld(page);
});

test("backend indisponível não impede a exploração local", async ({ page }) => {
  await forceCanvas(page);
  await page.route("**/api/v1/status?**", (route) =>
    route.abort("connectionrefused"),
  );
  await page.goto(app.url);
  await expect(page.getByText("Servidor local indisponível")).toBeVisible();
  await enterWorld(page);
  await expect(page.getByText("Servidor local indisponível")).toBeVisible();
  await exitWorld(page);
});

test("aparência e autorização de teste preservadas ao atravessar um portal", async ({
  page,
}) => {
  await forceCanvas(page);
  await page.goto(app.url);
  await page.getByRole("button", { name: "Iniciar", exact: true }).click();
  const preview = page.getByRole("img", { name: /Aparência do treinador/ });
  for (const label of [
    "Aparência base",
    "Tom de pele",
    "Estilo de cabelo",
    "Cor do cabelo",
    "Roupa",
    "Cor da roupa",
  ]) {
    const old = await preview.evaluate((canvas: HTMLCanvasElement) =>
      canvas.toDataURL(),
    );
    await page.getByLabel(label, { exact: true }).selectOption("2");
    await expect
      .poll(() =>
        preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL()),
      )
      .not.toBe(old);
  }
  await page.getByRole("button", { name: "Confirmar aparência" }).click();
  await expect(sceneCanvas(page)).toBeVisible();
  await page.evaluate(() => window.tecmonD02Harness.permission(true));
  const before = await page.evaluate(() => window.tecmonD02Harness.sample());
  await leaveCity(page, "eldoria-route-01");
  await expect(page.getByTestId("running-state")).toContainText(
    "Corrida disponível",
  );
  expect(
    (await page.evaluate(() => window.tecmonD02Harness.sample())).appearance,
  ).toEqual(before.appearance);
  await returnCity(page, "eldoria-route-01");
  await exitWorld(page);
});
