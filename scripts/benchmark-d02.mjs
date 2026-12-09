import { chromium } from "@playwright/test";
import { preview } from "vite";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { startServer } from "../apps/server/dist/runtime.js";

const root = resolve("apps/web");
const out = resolve(".local/d02/evidence/performance");
const dist = resolve(".local/d02/benchmark-dist");
await mkdir(out, { recursive: true });
const buildManifest = JSON.parse(
  await readFile(resolve(root, "dist/.vite/manifest.json"), "utf8"),
);
const files = Object.values(buildManifest).filter((item) =>
  item.file.endsWith(".js"),
);
const report = {
  method:
    "Build otimizado modo d02-test, loopback, Chrome visível, três janelas de 8 s nos quatro cenários principais; laboratório, sem carga multiplayer",
  scenes: {},
  errors: [],
};
report.bundle = await Promise.all(
  files.map(async (item) => {
    const raw = await readFile(resolve(root, "dist", item.file));
    return {
      file: item.file,
      entry: !!item.isEntry,
      bytes: raw.length,
      gzip: gzipSync(raw).length,
    };
  }),
);
const percentile = (values, part) =>
  [...values].sort((a, b) => a - b)[Math.ceil(values.length * part) - 1];
let server, web, browser;
try {
  server = await startServer({ httpPort: 0, realtimePort: 0 });
  web = await preview({
    root,
    mode: "d02-test",
    build: { outDir: dist },
    preview: { host: "127.0.0.1", port: 0, proxy: { "/api": server.http } },
  });
  const url = "http://127.0.0.1:" + web.httpServer.address().port;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: false });
    report.browserMode = "Chrome visível";
  } catch {
    browser = await chromium.launch();
    report.browserMode = "Chromium headless";
  }
  report.browserVersion = browser.version();
  const page = await browser.newPage({
    reducedMotion: "no-preference",
    viewport: { width: 1280, height: 720 },
  });
  page.on("pageerror", (error) => report.errors.push(error.message));
  const client = await page.context().newCDPSession(page);
  await client.send("Performance.enable");
  const sys = await browser.newBrowserCDPSession();
  async function sample(ms) {
    const raf = await page.evaluate(
      (duration) =>
        new Promise((resolve) => {
          const gaps = [];
          let started, last;
          let initialFrames = 0;
          function tick(t) {
            if (started === undefined) {
              started = t;
              last = t;
              initialFrames = window.tecmonD02Harness?.sample().frames ?? 0;
            } else {
              gaps.push(t - last);
              last = t;
            }
            if (t - started >= duration) {
              const finalFrames = window.tecmonD02Harness?.sample().frames ?? 0;
              resolve({
                gaps,
                time: t - started,
                frames: finalFrames - initialFrames,
              });
            } else requestAnimationFrame(tick);
          }
          requestAnimationFrame(tick);
        }),
      ms,
    );
    const { metrics } = await client.send("Performance.getMetrics");
    const { processInfo } = await sys.send("SystemInfo.getProcessInfo");
    const ids = processInfo
      .map((item) => item.id)
      .filter(Number.isInteger)
      .join(",");
    const json = execFileSync(
      "pwsh",
      [
        "-NoProfile",
        "-Command",
        `@(Get-Process -Id ${ids} -ErrorAction SilentlyContinue | Select-Object Id, WorkingSet64) | ConvertTo-Json -Compress`,
      ],
      { windowsHide: true, encoding: "utf8" },
    ).trim();
    const sizes = json ? [JSON.parse(json)].flat() : [];
    const types = Object.fromEntries(
      [...new Set(processInfo.map((item) => item.type))].map((type) => {
        const group = processInfo.filter((item) => item.type === type);
        return [
          type,
          {
            count: group.length,
            cpuSeconds: group.reduce((sum, item) => sum + item.cpuTime, 0),
            rssBytes: sizes
              .filter((item) => group.some((p) => p.id === item.Id))
              .reduce((sum, item) => sum + item.WorkingSet64, 0),
          },
        ];
      }),
    );
    return {
      elapsedMs: raf.time,
      rafPerSecond: (raf.gaps.length * 1000) / raf.time,
      p50Ms: percentile(raf.gaps, 0.5),
      p95Ms: percentile(raf.gaps, 0.95),
      p99Ms: percentile(raf.gaps, 0.99),
      worldUpdatesPerSecond: (raf.frames * 1000) / raf.time,
      heapBytes: metrics.find((item) => item.name === "JSHeapUsedSize")?.value,
      processes: types,
    };
  }
  async function benchmark(name, rounds = 1, ms = 6000) {
    const samples = [];
    for (let i = 0; i < rounds; i++) {
      samples.push(await sample(ms));
    }
    report.scenes[name] = samples;
    console.log(
      "D02 BENCH",
      name,
      samples.map((entry) => entry.rafPerSecond.toFixed(1)),
    );
  }
  const navigate = performance.now();
  await page.goto(url + "/?diagnostico=d02");
  await page.getByRole("heading", { name: "TECMON", exact: true }).waitFor();
  report.firstMenuMs = performance.now() - navigate;
  report.menuResources = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((item) => new URL(item.name).pathname),
  );
  await benchmark("menu");
  const start = () =>
    page.getByRole("button", { name: "Iniciar", exact: true }).click();
  const confirm = () =>
    page.getByRole("button", { name: "Confirmar aparência" }).click();
  const canvas = page.getByTestId("world-canvas").locator("canvas");
  const city = () => page.getByTestId("world-map").getAttribute("data-map");
  async function move(key, steps) {
    await page.keyboard.down(key);
    await page.evaluate(
      (steps) => window.tecmonD02Harness.advance(steps),
      steps,
    );
    await page.keyboard.up(key);
  }
  async function switchTo(key, steps, target) {
    const started = performance.now();
    await move(key, steps);
    await page.waitForFunction(
      (target) =>
        document.querySelector('[data-testid="world-map"]')?.dataset.map ===
        target,
      target,
    );
    await page.getByText("Carregando mapa…").waitFor({ state: "hidden" });
    report.transitions ??= [];
    report.transitions.push({ target, ms: performance.now() - started });
  }
  await start();
  await page.getByLabel("Estilo de cabelo").selectOption("3");
  await page.getByLabel("Cor da roupa").selectOption("2");
  await benchmark("personalizacao");
  let startTime = performance.now();
  await confirm();
  await canvas.waitFor();
  report.entryWebGLMs = performance.now() - startTime;
  report.rendererInfo = await canvas.evaluate((el) => {
    const gl = el.getContext("webgl");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    return {
      webgl: !!gl,
      adapter: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null,
    };
  });
  if (!report.rendererInfo.webgl)
    throw new Error("Chrome não disponibilizou WebGL");
  await benchmark("cidade-dia-WebGL", 3, 8000);
  await page.evaluate(() => window.tecmonD02Harness.hour(21));
  await page.getByTestId("world-clock").getByText("Noite").waitFor();
  await benchmark("cidade-noite-WebGL", 3, 8000);
  await page.screenshot({ path: resolve(out, "cidade-hardware.png") });
  await switchTo("ArrowLeft", 45, "eldoria-route-01");
  await benchmark("rota-01-WebGL");
  await switchTo("ArrowLeft", 12, "eldoria-starter-town");
  await switchTo("ArrowRight", 85, "eldoria-route-02");
  await promiseMovement();
  await benchmark("rota-02-WebGL");
  await switchTo("ArrowLeft", 85, "eldoria-starter-town");
  await move("ArrowLeft", 36);
  await switchTo("ArrowUp", 32, "recovery-center");
  await benchmark("interior-WebGL");
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: "Sair para tela inicial" }).click();
  await page.getByRole("button", { name: "Configurações" }).click();
  await page.getByLabel("Renderizador").selectOption("canvas");
  await page.getByRole("button", { name: "Fechar" }).click();
  await start();
  startTime = performance.now();
  await confirm();
  await canvas.waitFor();
  report.entryCanvasMs = performance.now() - startTime;
  await page.evaluate(() => window.tecmonD02Harness.hour(8));
  await benchmark("cidade-dia-Canvas", 3, 8000);
  await page.evaluate(() => window.tecmonD02Harness.hour(21));
  await benchmark("cidade-noite-Canvas", 3, 8000);
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: "Sair para tela inicial" }).click();
  await canvas.waitFor({ state: "detached" });
  report.after = await page.evaluate(() => window.tecmonD02Harness.sample());
  const http = [];
  for (let i = 0; i < 30; i++) {
    const start = performance.now();
    const response = await fetch(server.http + "/health/live");
    if (!response.ok) throw new Error("Health inválido");
    await response.text();
    http.push(performance.now() - start);
  }
  report.httpMs = { p50: percentile(http, 0.5), p95: percentile(http, 0.95) };
  async function promiseMovement() {
    const from = await page.evaluate(
      () => window.tecmonD02Harness.sample().position.x,
    );
    await page.keyboard.down("ArrowRight");
    try {
      await benchmark("movimento-continuo-WebGL", 1, 2500);
    } finally {
      await page.keyboard.up("ArrowRight");
    }
    report.movement = {
      from,
      to: await page.evaluate(
        () => window.tecmonD02Harness.sample().position.x,
      ),
      map: await city(),
    };
  }
} catch (error) {
  report.errors.push(error.message);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (web) await new Promise((resolve) => web.httpServer.close(resolve));
  await server?.close();
  report.listenersAfter = {
    http: server?.app.server.listening ?? false,
    web: web?.httpServer.listening ?? false,
  };
  await writeFile(
    resolve(out, "benchmark.json"),
    JSON.stringify(report, null, 2),
  );
}
