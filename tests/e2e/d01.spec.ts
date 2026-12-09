import { mkdir } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import { startServer } from "../../apps/server/src/runtime.js";

let server: ViteDevServer;
let backend: Awaited<ReturnType<typeof startServer>>;
let url: string;
const evidence = process.env.D01_SCREENSHOTS;
test.beforeAll(async () => {
  backend = await startServer({ httpPort: 0, realtimePort: 0 });
  server = await createServer({
    root: resolve("apps/web"),
    server: {
      host: "127.0.0.1",
      port: 0,
      hmr: false,
      proxy: { "/api": backend.http },
    },
  });
  await server.listen();
  url = `http://127.0.0.1:${(server.httpServer?.address() as AddressInfo).port}/d01.html`;
  if (evidence) await mkdir(evidence, { recursive: true });
});
test.afterAll(async () => {
  await server?.close();
  await backend?.close();
});
async function screenshot(page: Page, name: string) {
  if (evidence)
    await page.screenshot({ path: resolve(evidence, name + ".png") });
}
async function disableContext(page: Page, includeCanvas = false) {
  await page.addInitScript((all) => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value(this: HTMLCanvasElement, type: string, options?: object) {
        if (
          type.includes("webgl") ||
          (all && type === "2d" && this.getAttribute("role") === "img")
        )
          return null;
        return Reflect.apply(getContext, this, [type, options]);
      },
    });
  }, includeCanvas);
}
const start = (page: Page) =>
  page.getByRole("button", { name: "Iniciar" }).click();
const canvas = (page: Page) =>
  page.getByTestId("canvas-host").locator("canvas");

test("menu, créditos, teclado, backend real e shell sem Phaser", async ({
  page,
}) => {
  const requested: string[] = [];
  page.on("request", (request) =>
    requested.push(new URL(request.url()).pathname),
  );
  await page.goto(url);
  await expect(page.getByRole("heading", { name: "TECMON" })).toBeVisible();
  await expect(page.getByText("Pré-alpha D01")).toBeVisible();
  await expect(page.getByText("Servidor local disponível")).toBeVisible();
  expect(requested.some((path) => /phaser|game\/bootstrap/i.test(path))).toBe(
    false,
  );
  await screenshot(page, "01-menu");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Iniciar" })).toBeFocused();
  expect(
    await page
      .getByRole("button", { name: "Iniciar" })
      .evaluate((e) => getComputedStyle(e).outlineStyle),
  ).toBe("solid");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Configurações" }),
  ).toBeVisible();
  await page
    .getByRole("checkbox", { name: "Reduzir animações" })
    .press("Space");
  await expect(page.locator(".shell")).toHaveAttribute("data-reduced", "true");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Configurações" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Créditos" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("WebGL real, cena visível, resize e contexto perdido com retorno seguro", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value(this: HTMLCanvasElement, type: string, options?: object) {
        return Reflect.apply(getContext, this, [
          type,
          type === "webgl"
            ? { ...options, preserveDrawingBuffer: true }
            : options,
        ]);
      },
    });
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  await page.route("**/src/game/bootstrap.*", async (route) => {
    await expect(page.getByText("Carregando cena técnica…")).toBeVisible();
    await screenshot(page, "02-carregamento");
    await route.continue();
  });
  await start(page);
  await expect(page.getByText("Renderizador:")).toContainText("WebGL");
  await expect(canvas(page)).toBeVisible();
  const gl = await canvas(page).evaluate((element: HTMLCanvasElement) => {
    const context = element.getContext("webgl");
    const info = context?.getExtension("WEBGL_debug_renderer_info");
    return {
      width: element.width,
      height: element.height,
      webgl: !!context,
      renderer: info
        ? (context?.getParameter(info.UNMASKED_RENDERER_WEBGL) as string)
        : "indisponível",
    };
  });
  expect(gl).toMatchObject({ width: 480, height: 320, webgl: true });
  expect(
    await canvas(page).evaluate((element: HTMLCanvasElement) => {
      const context = element.getContext("webgl");
      const color = new Uint8Array(4);
      context?.readPixels(
        239,
        320 - 157,
        1,
        1,
        context.RGBA,
        context.UNSIGNED_BYTE,
        color,
      );
      return Array.from(color);
    }),
  ).toEqual([20, 36, 56, 255]);
  console.log("TECMON_WEBGL", JSON.stringify(gl));
  await screenshot(page, "03-webgl");
  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = await canvas(page).boundingBox();
  expect(bounds && bounds.width / bounds.height).toBeCloseTo(1.5, 1);
  const extension = await canvas(page).evaluate(
    (element: HTMLCanvasElement) => {
      const lose = element
        .getContext("webgl")
        ?.getExtension("WEBGL_lose_context");
      lose?.loseContext();
      return !!lose;
    },
  );
  expect(extension).toBe(true);
  await expect(page.getByRole("alert")).toContainText(
    "contexto WebGL foi perdido",
  );
  await expect(canvas(page)).toHaveCount(0);
  await screenshot(page, "05-contexto-perdido");
  await page.getByRole("button", { name: "Voltar ao menu" }).click();
  await expect(page.getByRole("button", { name: "Iniciar" })).toBeFocused();
  await start(page);
  await expect(page.getByText("Renderizador:")).toContainText("WebGL");
  expect(errors).toEqual([]);
});

test("fallback Canvas real com pixel visível e 20 ciclos de montagem", async ({
  page,
}) => {
  await disableContext(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  const durations: number[] = [];
  const cdp = await page.context().newCDPSession(page);
  let earlyListeners = 0;
  for (let i = 0; i < 20; i++) {
    const t = performance.now();
    await start(page);
    await expect(page.getByText("Renderizador:")).toContainText(
      "Canvas (fallback)",
    );
    durations.push(performance.now() - t);
    await expect(canvas(page)).toHaveCount(1);
    if (i === 0) {
      expect(
        await canvas(page).evaluate((element: HTMLCanvasElement) =>
          Array.from(
            element.getContext("2d")?.getImageData(239, 156, 1, 1).data ?? [],
          ),
        ),
      ).toEqual([20, 36, 56, 255]);
      await screenshot(page, "04-canvas");
    }
    await page.getByRole("button", { name: "Voltar ao menu" }).click();
    await expect(page.locator("canvas")).toHaveCount(0);
    if (i === 4 || i === 19) {
      await cdp.send("HeapProfiler.collectGarbage");
      const { jsEventListeners } = await cdp.send("Memory.getDOMCounters");
      if (i === 4) earlyListeners = jsEventListeners;
      else {
        console.log(
          "TECMON_LISTENERS",
          JSON.stringify({ after5: earlyListeners, after20: jsEventListeners }),
        );
        expect(jsEventListeners).toBeLessThanOrEqual(earlyListeners + 2);
      }
    }
  }
  console.log("TECMON_CYCLES", JSON.stringify(durations));
  expect(errors).toEqual([]);
});

test("limpa a tentativa WebGL antes do fallback quando o renderer falha", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const seen = new WeakSet<HTMLCanvasElement>();
    const getContext = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value(this: HTMLCanvasElement, type: string, options?: object) {
        if (type.includes("webgl")) {
          if (seen.has(this)) return null;
          seen.add(this);
        }
        return Reflect.apply(getContext, this, [type, options]);
      },
    });
  });
  await page.goto(url);
  await start(page);
  await expect(page.getByText("Renderizador:")).toContainText(
    "Canvas (fallback)",
  );
  await expect(canvas(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Voltar ao menu" }).click();
  await expect(page.locator("canvas")).toHaveCount(0);
});

test("Canvas explícito e tratamento da falta dos dois renderizadores", async ({
  page,
}) => {
  await page.goto(url);
  await page.getByRole("button", { name: "Configurações" }).click();
  await page.getByLabel("Renderizador").selectOption("canvas");
  await page.getByRole("button", { name: "Fechar" }).click();
  await start(page);
  await expect(page.getByText("Renderizador:")).toContainText("Canvas");
  await expect(page.getByText("fallback")).toHaveCount(0);
  await disableContext(page, true);
  await page.reload();
  await start(page);
  await expect(page.getByRole("alert")).toContainText("não pôde ser iniciada");
  await expect(canvas(page)).toHaveCount(0);
  await screenshot(page, "06-falha-grafica");
  await page.getByRole("button", { name: "Voltar ao menu" }).click();
  await expect(page.getByRole("heading", { name: "TECMON" })).toBeVisible();
});

test("comunicação indisponível, resposta inválida, versão, timeout e retry real", async ({
  page,
}) => {
  const pattern = "**/api/v1/status?**";
  await page.route(pattern, (route) => route.abort());
  await page.goto(url);
  await expect(page.getByText("Servidor local indisponível")).toBeVisible();
  await page.unroute(pattern);
  await page.route(pattern, (route) =>
    route.fulfill({ contentType: "application/json", body: "{" }),
  );
  await page.getByRole("button", { name: "Verificar conexão" }).click();
  await expect(
    page.getByText("Falha na comunicação com o servidor"),
  ).toBeVisible();
  await page.unroute(pattern);
  await page.route(pattern, (route) =>
    route.fulfill({
      status: 409,
      json: {
        type: "protocol.error",
        requestId: new URL(route.request().url()).searchParams.get("requestId"),
        version: 1,
        payload: { code: "VERSION_MISMATCH" },
      },
    }),
  );
  await page.getByRole("button", { name: "Verificar conexão" }).click();
  await expect(
    page.getByText("Protocolo do servidor incompatível"),
  ).toBeVisible();
  await page.unroute(pattern);
  let unblock: () => void = () => undefined;
  await page.route(pattern, async (route) => {
    await new Promise<void>((release) => {
      unblock = release;
    });
    await route.abort().catch(() => {});
  });
  try {
    await page.getByRole("button", { name: "Verificar conexão" }).click();
    await expect(
      page.getByText("Falha na comunicação com o servidor"),
    ).toBeVisible();
  } finally {
    unblock();
  }
  await page.unroute(pattern);
  await page.getByRole("button", { name: "Verificar conexão" }).click();
  await expect(page.getByText("Servidor local disponível")).toBeVisible();
});

test("arte indisponível oferece retry e volta a renderizar", async ({
  page,
}) => {
  await page.route("**/art/foundation.png", (route) => route.abort());
  await page.goto(url);
  await start(page);
  await expect(page.getByRole("alert")).toContainText("arte da cena");
  await screenshot(page, "07-falha-asset");
  await page.unroute("**/art/foundation.png");
  await page.getByRole("button", { name: "Tentar novamente" }).click();
  await expect(canvas(page)).toBeVisible();
});

for (const [width, height] of [
  [360, 640],
  [390, 844],
  [768, 1024],
  [1280, 720],
  [1920, 1080],
]) {
  test(`viewport ${width}×${height} e proporção do canvas`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: width < 500,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      await disableContext(page);
      await page.goto(url);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
      if (width < 500)
        await page.getByRole("button", { name: "Iniciar" }).tap();
      else await start(page);
      await expect(canvas(page)).toBeVisible();
      const bounds = await canvas(page).boundingBox();
      expect(bounds && bounds.width / bounds.height).toBeCloseTo(1.5, 1);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
      if (width === 390) await screenshot(page, "08-celular-canvas");
    } finally {
      await context.close();
    }
  });
}
