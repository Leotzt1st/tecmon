import { chromium } from "@playwright/test";
import { preview } from "vite";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { startServer } from "../apps/server/dist/runtime.js";

const out = resolve(".local/d03/evidence/browser");
await mkdir(out, { recursive: true });
const n = Number(process.argv[2] ?? 60);
const pilot = process.argv.includes("--pilot");
if (!Number.isInteger(n) || n < 1 || n > 60) throw Error("Duração inválida");
const server = await startServer({ httpPort: 0, realtimePort: 0 });
const web = await preview({
  root: resolve("apps/web"),
  mode: "d02-test",
  build: { outDir: resolve(".local/d03/browser-dist") },
  preview: {
    host: "127.0.0.1",
    port: 0,
    proxy: {
      "/api": server.http,
      "/realtime": {
        target: server.realtime,
        ws: true,
        rewrite: (path) => path.slice("/realtime".length),
      },
    },
  },
});
const url = "http://127.0.0.1:" + web.httpServer.address().port;
server.allowWebOrigin(url);
const results = [];
async function browserProcesses(cdp) {
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  const ids = processInfo.map((p) => p.id).join(",");
  const sizes = JSON.parse(
    execFileSync(
      "pwsh",
      [
        "-NoProfile",
        "-Command",
        "ConvertTo-Json -InputObject @(Get-Process -Id " +
          ids +
          " -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,PrivateMemorySize64) -Compress",
      ],
      { encoding: "utf8", windowsHide: true },
    ),
  );
  return processInfo.map((p) => ({
    type: p.type,
    cpuSeconds: p.cpuTime,
    rssBytes: sizes.find((s) => s.Id === p.id)?.WorkingSet64,
    privateBytes: sizes.find((s) => s.Id === p.id)?.PrivateMemorySize64,
  }));
}
try {
  for (const scenario of [
    { id: "B06", canvas: 0, economy: false },
    { id: "B07", canvas: 1, economy: false },
    { id: "B08", canvas: 0, economy: true },
  ]) {
    for (let sample = 1; sample <= (pilot ? 1 : 3); sample++) {
      const result = { ...scenario, sample, valid: false, errors: [] };
      const browser = await chromium.launch({
        channel: "chrome",
        headless: true,
      });
      try {
        const sys = await browser.newBrowserCDPSession();
        const pages = [];
        const writeSessions = [];
        const initial = performance.now();
        for (let i = 0; i < 3; i++) {
          const context = await browser.newContext({
            viewport: { width: 1280, height: 720 },
          });
          const page = await context.newPage();
          const cdp = await context.newCDPSession(page);
          await cdp.send("Performance.enable");
          const wire = { sent: 0, received: 0 };
          cdp.on("Network.webSocketFrameSent", ({ response }) => {
            wire.sent += Buffer.byteLength(
              response.payloadData,
              response.opcode === 2 ? "base64" : "utf8",
            );
          });
          cdp.on("Network.webSocketFrameReceived", ({ response }) => {
            wire.received += Buffer.byteLength(
              response.payloadData,
              response.opcode === 2 ? "base64" : "utf8",
            );
          });
          await cdp.send("Network.enable");
          page.on("pageerror", (error) => result.errors.push(error.message));
          await page.goto(url);
          if (scenario.economy || i < scenario.canvas) {
            await page.getByRole("button", { name: "Configurações" }).click();
            if (scenario.economy)
              await page
                .getByRole("combobox", { name: "Perfil gráfico", exact: true })
                .selectOption("economy");
            if (i < scenario.canvas)
              await page.getByLabel("Renderizador").selectOption("canvas");
            await page
              .getByRole("button", { name: "Fechar", exact: true })
              .click();
          }
          await page
            .getByRole("button", { name: "Iniciar", exact: true })
            .click();
          await page
            .getByRole("textbox", { name: "Nome temporário", exact: true })
            .fill("Benchmark " + (i + 1));
          await page
            .getByRole("button", { name: "Confirmar aparência" })
            .click();
          const canvas = page.getByTestId("world-canvas").locator("canvas");
          await canvas.waitFor({ timeout: 12000 });
          const adapter = await canvas.evaluate((node, wantCanvas) => {
            if (wantCanvas) return node.getContext("2d") ? "Canvas 2D" : null;
            const gl = node.getContext("webgl");
            const ext = gl?.getExtension("WEBGL_debug_renderer_info");
            return gl
              ? ext
                ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
                : "WebGL"
              : null;
          }, i < scenario.canvas);
          if (!adapter) throw Error("Renderer indisponível");
          pages.push({ page, cdp, wire, adapter });
          writeSessions.push({
            renderer: i < scenario.canvas ? "Canvas" : "WebGL",
            adapter,
          });
        }
        for (const { page } of pages)
          await page.getByText("3 no mapa", { exact: false }).waitFor();
        await new Promise((done) => setTimeout(done, 2000));
        result.before = await browserProcesses(sys);
        result.serverBefore = {
          memory: process.memoryUsage(),
          cpu: process.cpuUsage(),
          world: server.world(),
        };
        result.setupMs = performance.now() - initial;
        await Promise.all(
          pages.map(({ page }) => page.keyboard.down("ArrowDown")),
        );
        await new Promise((done) => setTimeout(done, 220));
        await Promise.all(
          pages.map(({ page }) => page.keyboard.up("ArrowDown")),
        );
        const frames = await Promise.all(
          pages.map(async ({ page, cdp, wire }) => {
            const net = { ...wire };
            const metric = await page.evaluate(
              async (duration) =>
                await new Promise((done) => {
                  let first, last, framesStart;
                  const gaps = [];
                  function frame(t) {
                    if (first === undefined) {
                      first = t;
                      framesStart = window.tecmonD02Harness.sample().frames;
                    } else gaps.push(t - last);
                    last = t;
                    if (t - first < duration) {
                      requestAnimationFrame(frame);
                      return;
                    }
                    gaps.sort((a, b) => a - b);
                    const pos = (part) =>
                      gaps[Math.ceil(gaps.length * part) - 1];
                    const state = window.tecmonD02Harness.sample();
                    done({
                      durationMs: t - first,
                      raf: gaps.length,
                      updates: state.frames - framesStart,
                      p50: pos(0.5),
                      p95: pos(0.95),
                      p99: pos(0.99),
                      remoteSprites: state.remoteSprites,
                      remoteTextures: state.remoteTextures,
                      visible: document.visibilityState,
                    });
                  }
                  requestAnimationFrame(frame);
                }),
              n * 1000,
            );
            const { metrics } = await cdp.send("Performance.getMetrics");
            return {
              ...metric,
              heapBytes: metrics.find((m) => m.name === "JSHeapUsedSize")
                ?.value,
              wire: {
                sent: wire.sent - net.sent,
                received: wire.received - net.received,
              },
            };
          }),
        );
        result.after = await browserProcesses(sys);
        result.serverAfter = {
          memory: process.memoryUsage(),
          cpu: process.cpuUsage(),
          world: server.world(),
        };
        result.frames = frames;
        result.clients = writeSessions;
        if (sample === 1)
          await pages[0].page.screenshot({
            path: resolve(out, scenario.id + ".png"),
          });
        await Promise.all(
          pages.map(async ({ page }) => {
            await page
              .getByRole("button", { name: "Menu", exact: true })
              .click();
            await page
              .getByRole("button", { name: "Sair para tela inicial" })
              .click();
            await page.locator("canvas").waitFor({ state: "detached" });
          }),
        );
        result.afterClose = server.world();
        result.valid =
          frames.every(
            (f) =>
              f.durationMs >= n * 1000 - 2 &&
              f.visible === "visible" &&
              f.remoteSprites === 2,
          ) && !result.errors.length;
      } catch (error) {
        result.errors.push(error.message);
      } finally {
        await browser.close();
        results.push(result);
        await writeFile(
          resolve(
            out,
            pilot ? "benchmark-graphics-pilot.json" : "benchmark-graphics.json",
          ),
          JSON.stringify(results, null, 2),
        );
        console.log(
          scenario.id,
          sample,
          result.valid,
          result.frames?.map((f) => f.durationMs),
          result.errors,
        );
      }
    }
  }
} finally {
  await new Promise((done) => web.httpServer.close(done));
  await server.close();
}
