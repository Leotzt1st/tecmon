import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { chromium } from "@playwright/test";
import { preview } from "vite";
import { startServer } from "../apps/server/dist/runtime.js";

const out = resolve(".local/d01/evidence/performance");
await mkdir(out, { recursive: true });
const report = {
  method: "Windows, Chromium, rAF 3 × 20 s por renderizador",
  errors: [],
};
const dist = resolve("apps/web/dist");
const manifest = JSON.parse(
  await readFile(resolve(dist, ".vite/manifest.json"), "utf8"),
);
const files = Object.values(manifest).filter((item) =>
  item.file.endsWith(".js"),
);
report.bundle = await Promise.all(
  files.map(async (item) => {
    const bytes = await readFile(resolve(dist, item.file));
    return {
      name: basename(item.file),
      entry: !!item.isEntry,
      bytes: bytes.length,
      gzip: gzipSync(bytes, { level: 9 }).length,
    };
  }),
);
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * p) - 1];
};
const rounds = 3;
const ms = 20_000;
let server, web, browser;
function memory(ids) {
  const idsText = ids.filter(Number.isInteger).join(",");
  if (!idsText) return [];
  const json = execFileSync(
    "pwsh",
    [
      "-NoProfile",
      "-Command",
      `@(Get-Process -Id ${idsText} -ErrorAction SilentlyContinue | Select-Object Id, WorkingSet64) | ConvertTo-Json -Compress`,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  return json.trim() ? [JSON.parse(json)].flat() : [];
}
try {
  server = await startServer({ httpPort: 0, realtimePort: 0 });
  const http = [];
  for (let i = 0; i < 3; i++) {
    const cpu = process.cpuUsage();
    const start = performance.now();
    for (let request = 0; request < 30; request++) {
      const t = performance.now();
      const response = await fetch(server.http + "/health/live");
      if (!response.ok) throw new Error("Liveness indisponível");
      await response.arrayBuffer();
      http.push(performance.now() - t);
    }
    report.server ??= [];
    report.server.push({
      wallMs: performance.now() - start,
      cpu: process.cpuUsage(cpu),
      rssBytes: process.memoryUsage().rss,
    });
  }
  report.httpLatency = {
    requests: http.length,
    p50Ms: percentile(http, 0.5),
    p95Ms: percentile(http, 0.95),
  };
  web = await preview({
    root: resolve("apps/web"),
    preview: { host: "127.0.0.1", port: 0, proxy: { "/api": server.http } },
  });
  const url = "http://127.0.0.1:" + web.httpServer.address().port;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: false });
    report.browserMode = "Chrome visível, opções padrão do Playwright";
  } catch {
    browser = await chromium.launch();
    report.browserMode = "Chromium headless do Playwright";
  }
  report.browserVersion = browser.version();
  const browserCDP = await browser.newBrowserCDPSession();
  const reportMemory = async () => {
    const { processInfo } = await browserCDP.send("SystemInfo.getProcessInfo");
    const sizes = memory(processInfo.map((p) => p.id));
    return Object.fromEntries(
      processInfo
        .map((p) => p.type)
        .filter((p, i, a) => a.indexOf(p) === i)
        .map((type) => {
          const group = processInfo.filter((p) => p.type === type);
          const rss = sizes
            .filter((item) => group.some((p) => p.id === item.Id))
            .reduce((sum, item) => sum + item.WorkingSet64, 0);
          return [
            type,
            {
              count: group.length,
              rssBytes: rss,
              cpuSeconds: group.reduce((sum, p) => sum + p.cpuTime, 0),
            },
          ];
        }),
    );
  };
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  page.on("pageerror", (error) => report.errors.push(error.message));
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Performance.enable");
  const snapshot = async () => {
    const { metrics } = await devtools.send("Performance.getMetrics");
    return Object.fromEntries(
      metrics
        .filter((item) =>
          [
            "JSHeapUsedSize",
            "TaskDuration",
            "Nodes",
            "JSEventListeners",
          ].includes(item.name),
        )
        .map((item) => [item.name, item.value]),
    );
  };
  report.menu = [];
  for (let i = 0; i < rounds; i++) {
    const t = performance.now();
    await page.goto(url, { waitUntil: "load" });
    await page.getByRole("heading", { name: "TECMON" }).waitFor();
    const menuMs = performance.now() - t;
    await page.getByText("Servidor local disponível").waitFor();
    report.menu.push({
      menuMs,
      metrics: await snapshot(),
      resources: await page.evaluate(() =>
        performance
          .getEntriesByType("resource")
          .map((r) => new URL(r.name).pathname),
      ),
      processes: await reportMemory(),
    });
  }
  report.graphics = {};
  for (const preference of ["auto", "canvas"]) {
    if (preference === "canvas") {
      await page.getByRole("button", { name: "Configurações" }).click();
      await page.getByLabel("Renderizador").selectOption("canvas");
      await page.getByRole("button", { name: "Fechar" }).click();
    }
    const t = performance.now();
    await page.getByRole("button", { name: "Iniciar" }).click();
    await page.locator(".canvas-host canvas").waitFor({ timeout: 12000 });
    const startupMs = performance.now() - t;
    const renderer = await page.locator(".graphics-header p").innerText();
    const adapter = await page
      .locator(".canvas-host canvas")
      .evaluate((canvas) => {
        const gl = canvas.getContext("webgl");
        const info = gl?.getExtension("WEBGL_debug_renderer_info");
        return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
      });
    const samples = [];
    for (let i = 0; i < rounds; i++) {
      const frames = await page.evaluate(
        (ms) =>
          new Promise((resolve) => {
            const gaps = [];
            let start, last;
            function tick(now) {
              if (start === undefined) {
                start = now;
                last = now;
              } else {
                gaps.push(now - last);
                last = now;
              }
              if (now - start >= ms) resolve({ gaps, elapsed: now - start });
              else requestAnimationFrame(tick);
            }
            requestAnimationFrame(tick);
          }),
        ms,
      );
      samples.push({
        elapsedMs: frames.elapsed,
        fps: (frames.gaps.length * 1000) / frames.elapsed,
        p50Ms: percentile(frames.gaps, 0.5),
        p95Ms: percentile(frames.gaps, 0.95),
        metrics: await snapshot(),
        processes: await reportMemory(),
      });
    }
    report.graphics[preference] = { renderer, adapter, startupMs, samples };
    if (preference === "auto")
      await page.screenshot({ path: resolve(out, "chrome-visivel.png") });
    await page.getByRole("button", { name: "Voltar ao menu" }).click();
    await page.locator("canvas").waitFor({ state: "detached" });
  }
  report.cycles = [];
  for (let i = 0; i < 20; i++) {
    await page.getByRole("button", { name: "Iniciar" }).click();
    await page.locator(".canvas-host canvas").waitFor();
    await page.getByRole("button", { name: "Voltar ao menu" }).click();
    await page.locator("canvas").waitFor({ state: "detached" });
    if (i % 5 === 4) {
      await devtools.send("HeapProfiler.collectGarbage");
      report.cycles.push({ cycles: i + 1, metrics: await snapshot() });
    }
  }
  report.afterBrowser = {
    page: await snapshot(),
    canvas: await page.locator("canvas").count(),
  };
} catch (error) {
  report.errors.push(error.message);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (web) await new Promise((done) => web.httpServer.close(done));
  await server?.close();
  report.httpListeningAfter = server?.app.server.listening ?? false;
  report.webListeningAfter = web?.httpServer.listening ?? false;
  await writeFile(
    resolve(out, "benchmark.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(
    JSON.stringify(
      {
        bundle: report.bundle,
        browser: report.browserMode,
        graphics: report.graphics,
        errors: report.errors,
      },
      null,
      2,
    ),
  );
}
