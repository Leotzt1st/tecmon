import { chromium } from "@playwright/test";
import { preview } from "vite";
import { execFileSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { startServer } from "../apps/server/dist/runtime.js";

const out = resolve("docs/d02-final/evidence/benchmarks");
const dist = resolve(".local/d02-final/benchmark-dist");
const root = resolve("apps/web");
await mkdir(out, { recursive: true });
const server = await startServer({ httpPort: 0, realtimePort: 0 });
const web = await preview({
  root,
  mode: "d02-test",
  build: { outDir: dist },
  preview: { host: "127.0.0.1", port: 0, proxy: { "/api": server.http } },
});
const url = "http://127.0.0.1:" + web.httpServer.address().port;
const logical = availableParallelism();
const pageURL = "/health/live";
const liveSamples = [];
const reportPath = resolve(out, "samples.json");
try {
  const former = JSON.parse(
    await readFile(reportPath, "utf8").catch(() => "[]"),
  );
  liveSamples.push(...former);
  let scenario = 0;
  for (const economy of [false, true])
    for (const renderer of ["WebGL", "Canvas"])
      for (const hour of [8, 21]) {
        scenario++;
        if (process.argv.includes("--pilot") && scenario !== 1) continue;
        if (process.argv.includes("--normal-only") && economy) continue;
        if (process.argv.includes("--economy-only") && !economy) continue;
        const id = "B" + String(scenario).padStart(2, "0");
        const target = process.argv.includes("--pilot") ? 1 : 3;
        for (let attempt = 0; attempt < target + 3; attempt++) {
          const passes = liveSamples.filter((s) => s.id === id && s.valid);
          if (passes.length >= target) break;
          const sample = {
            id,
            economy,
            renderer,
            hour,
            attempt: liveSamples.filter((s) => s.id === id).length + 1,
            viewport: [1280, 720],
            headless: true,
            logical,
            errors: [],
          };
          const browser = await chromium.launch({
            channel: "chrome",
            headless: true,
          });
          sample.browserVersion = browser.version();
          let tracked = [];
          try {
            const rootSession = await browser.newBrowserCDPSession();
            const page = await browser.newPage({
              viewport: { width: 1280, height: 720 },
              reducedMotion: "no-preference",
            });
            page.on("pageerror", (e) => sample.errors.push(e.message));
            async function processes() {
              const { processInfo } = await rootSession.send(
                "SystemInfo.getProcessInfo",
              );
              tracked = [
                ...new Set([...tracked, ...processInfo.map((x) => x.id)]),
              ];
              const windows = JSON.parse(
                execFileSync(
                  "pwsh",
                  [
                    "-NoProfile",
                    "-Command",
                    "ConvertTo-Json -InputObject @(Get-Process -Id " +
                      processInfo.map((x) => x.id).join(",") +
                      " -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,PrivateMemorySize64) -Compress",
                  ],
                  { windowsHide: true, encoding: "utf8" },
                ),
              );
              return {
                at: performance.now(),
                values: processInfo.map((x) => ({
                  ...x,
                  rssBytes: windows.find((p) => p.Id === x.id)?.WorkingSet64,
                  privateBytes: windows.find((p) => p.Id === x.id)
                    ?.PrivateMemorySize64,
                })),
              };
            }
            const cdp = await page.context().newCDPSession(page);
            await cdp.send("Performance.enable");
            sample.blank = await processes();
            const started = performance.now();
            await page.goto(url + "/?diagnostico=d02");
            await page
              .getByRole("heading", { name: "TECMON", exact: true })
              .waitFor();
            sample.menuMs = performance.now() - started;
            await page.getByRole("button", { name: "Configurações" }).click();
            if (renderer === "Canvas")
              await page.getByLabel("Renderizador").selectOption("canvas");
            if (economy)
              await page
                .getByRole("combobox", { name: "Perfil gráfico", exact: true })
                .selectOption("economy");
            await page
              .getByRole("button", { name: "Fechar", exact: true })
              .click();
            await page
              .getByRole("button", { name: "Iniciar", exact: true })
              .click();
            const entry = performance.now();
            await page
              .getByRole("button", { name: "Confirmar aparência" })
              .click();
            const canvas = page.getByTestId("world-canvas").locator("canvas");
            await canvas.waitFor();
            await page.getByText(renderer, { exact: true }).waitFor();
            sample.entryMs = performance.now() - entry;
            sample.adapter = await canvas.evaluate((node, renderer) => {
              if (renderer === "Canvas")
                return node.getContext("2d") ? "Canvas 2D" : null;
              const gl = node.getContext("webgl"),
                ext = gl?.getExtension("WEBGL_debug_renderer_info");
              return gl
                ? ext
                  ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
                  : "WebGL"
                : null;
            }, renderer);
            if (!sample.adapter) throw Error("Contexto gráfico ausente");
            await page.evaluate((h) => window.tecmonD02Harness.hour(h), hour);
            await page.waitForTimeout(4000);
            const http = performance.now();
            const response = await fetch(server.http + pageURL);
            if (!response.ok) throw Error("Backend indisponível");
            await response.text();
            sample.httpMs = performance.now() - http;
            sample.before = await processes();
            const begin = performance.now();
            sample.window = await page.evaluate(
              async (duration) =>
                await new Promise((done) => {
                  function probe() {
                    return window.tecmonD02Harness.sample();
                  }
                  let previous, zero, start;
                  const gaps = [];
                  function tick(t) {
                    if (zero === undefined) {
                      zero = t;
                      start = probe();
                    } else gaps.push(t - previous);
                    previous = t;
                    if (t - zero < duration) return requestAnimationFrame(tick);
                    const finish = probe();
                    gaps.sort((a, b) => a - b);
                    const q = (p) => gaps[Math.ceil(gaps.length * p) - 1];
                    done({
                      duration: t - zero,
                      callbacks: gaps.length,
                      updates: finish.frames - start.frames,
                      p50: q(0.5),
                      p95: q(0.95),
                      p99: q(0.99),
                      start,
                      finish,
                      visible: document.visibilityState,
                    });
                  }
                  requestAnimationFrame(tick);
                }),
              process.argv.includes("--pilot") ? 4000 : 60000,
            );
            sample.wallMs = performance.now() - begin;
            sample.after = await processes();
            const metrics = (await cdp.send("Performance.getMetrics")).metrics;
            sample.heapBytes = metrics.find(
              (x) => x.name === "JSHeapUsedSize",
            )?.value;
            sample.dom = await cdp.send("Memory.getDOMCounters");
            sample.cpuByType = {};
            for (const value of sample.after.values) {
              const first = sample.before.values.find((x) => x.id === value.id);
              if (first)
                sample.cpuByType[value.type] =
                  (sample.cpuByType[value.type] ?? 0) +
                  (100 * (value.cpuTime - first.cpuTime)) /
                    (sample.window.duration / 1000) /
                    logical;
            }
            if (passes.length === 0)
              await page.screenshot({ path: resolve(out, id + ".png") });
            await page
              .getByRole("button", { name: "Menu", exact: true })
              .click();
            await page
              .getByRole("button", { name: "Sair para tela inicial" })
              .click();
            await canvas.waitFor({ state: "detached" });
            sample.cleanup = await page.evaluate(() =>
              window.tecmonD02Harness.sample(),
            );
            sample.valid =
              sample.window.duration >= 60000 &&
              sample.window.visible === "visible" &&
              !sample.errors.length &&
              sample.cleanup.scenes === 0 &&
              sample.cleanup.timers === 0 &&
              sample.window.start.mapId === "eldoria-starter-town" &&
              sample.window.finish.mapId === sample.window.start.mapId;
          } catch (error) {
            sample.errors.push(error.message);
          } finally {
            await browser.close();
            sample.pidsRemaining = tracked.length
              ? JSON.parse(
                  execFileSync(
                    "pwsh",
                    [
                      "-NoProfile",
                      "-Command",
                      "ConvertTo-Json -InputObject @(Get-Process -Id " +
                        tracked.join(",") +
                        " -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id) -Compress",
                    ],
                    { windowsHide: true, encoding: "utf8" },
                  ),
                )
              : [];
            if (sample.pidsRemaining.length) sample.valid = false;
            liveSamples.push(sample);
            await writeFile(reportPath, JSON.stringify(liveSamples, null, 2));
            console.log(
              id,
              sample.attempt,
              sample.valid ?? false,
              sample.window?.duration,
              sample.adapter,
              sample.errors,
              sample.pidsRemaining,
            );
          }
          if (process.argv.includes("--pilot")) break;
        }
      }
} finally {
  await new Promise((done) => web.httpServer.close(done));
  await server.close();
}
