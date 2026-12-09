import { mkdir, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { finished } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import {
  destinations,
  enterWorld,
  exitWorld,
  forceCanvas,
  leaveCity,
  returnCity,
  sceneCanvas,
  serveWorld,
} from "../e2e/world-helpers.js";

let app: Awaited<ReturnType<typeof serveWorld>>;
test.beforeAll(async () => {
  app = await serveWorld();
});
test.afterAll(async () => {
  await app?.close();
});

for (const renderer of ["WebGL", "Canvas"] as const) {
  test(`100 ciclos completos ${renderer}`, async ({ browser }) => {
    test.setTimeout(480000);
    const out = resolve(
      process.env.D02F_MEMORY_EVIDENCE ?? ".local/d02/evidence/memory",
    );
    const heapDir = process.env.D02F_HEAP_DIR;
    await mkdir(out, { recursive: true });
    if (heapDir) await mkdir(heapDir, { recursive: true });
    const context = await browser.newContext({
      reducedMotion: "reduce",
      viewport: { width: 1280, height: 720 },
    });
    const page = await context.newPage();
    if (renderer === "Canvas") await forceCanvas(page);
    const client = await context.newCDPSession(page);
    const root = await browser.newBrowserCDPSession();
    await client.send("Performance.enable");
    const samples: unknown[] = [];
    const cycles: { cycle: number; map: string; roundTripMs: number }[] = [];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let adapter: string | undefined;
    async function sample(cycle: number, stabilized = false) {
      await client.send("HeapProfiler.collectGarbage");
      const dom = await client.send("Memory.getDOMCounters");
      const perf = await client.send("Performance.getMetrics");
      const { processInfo } = await root.send("SystemInfo.getProcessInfo");
      const resources = await page.evaluate(
        () => window.tecmonD02Harness?.sample() ?? null,
      );
      const canvases = await page.locator("canvas").count();
      const workingSet =
        heapDir && process.platform === "win32"
          ? JSON.parse(
              execFileSync(
                "pwsh",
                [
                  "-NoProfile",
                  "-Command",
                  `ConvertTo-Json -InputObject @(Get-Process -Id ${processInfo.map((p) => p.id).join(",")} -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,PrivateMemorySize64) -Compress`,
                ],
                { encoding: "utf8", windowsHide: true },
              ),
            )
          : undefined;
      const measure = {
        cycle,
        ...(stabilized ? { stabilized } : {}),
        heapBytes: perf.metrics.find(
          (metric) => metric.name === "JSHeapUsedSize",
        )?.value,
        ...dom,
        canvases,
        resources,
        processes: processInfo.reduce<Record<string, number>>((counts, p) => {
          counts[p.type] = (counts[p.type] ?? 0) + 1;
          return counts;
        }, {}),
        ...(workingSet
          ? {
              processMemory: processInfo.map((p) => {
                const stats = workingSet.find(
                  (m: { Id: number }) => m.Id === p.id,
                );
                return {
                  type: p.type,
                  cpuSeconds: p.cpuTime,
                  WorkingSet64: stats?.WorkingSet64,
                  PrivateMemorySize64: stats?.PrivateMemorySize64,
                };
              }),
            }
          : {}),
      };
      samples.push(measure);
      console.log("D02_MEMORY", renderer, JSON.stringify(measure));
      expect(canvases).toBe(0);
      if (cycle > 0)
        expect(resources).toMatchObject({
          scenes: 0,
          caches: 0,
          worldTextures: 0,
          controls: 0,
          effects: 0,
          timers: 0,
        });
      if (heapDir && (stabilized || [0, 10, 50, 100].includes(cycle))) {
        const file = createWriteStream(
          resolve(
            heapDir,
            `${renderer.toLowerCase()}-${stabilized ? "stable" : cycle}.heapsnapshot`,
          ),
        );
        const drain = finished(file);
        const chunk = ({ chunk }: { chunk: string }) => file.write(chunk);
        client.on("HeapProfiler.addHeapSnapshotChunk", chunk);
        try {
          await client.send("HeapProfiler.takeHeapSnapshot");
        } finally {
          client.off("HeapProfiler.addHeapSnapshotChunk", chunk);
          file.end();
          await drain;
        }
      }
    }
    try {
      await page.goto(app.url);
      await sample(0);
      for (let i = 1; i <= 100; i++) {
        const zone = destinations[(i - 1) % destinations.length];
        await enterWorld(page);
        if (i === 1) {
          await expect(page.getByText(renderer, { exact: true })).toBeVisible();
          if (renderer === "WebGL")
            adapter = await sceneCanvas(page).evaluate(
              (canvas: HTMLCanvasElement) => {
                const gl = canvas.getContext("webgl");
                const ext = gl?.getExtension("WEBGL_debug_renderer_info");
                return ext
                  ? String(gl?.getParameter(ext.UNMASKED_RENDERER_WEBGL))
                  : undefined;
              },
            );
        }
        await expect(sceneCanvas(page)).toHaveCount(1);
        const before = await page.evaluate(
          () => window.tecmonD02Harness.sample().transitions,
        );
        const start = performance.now();
        await leaveCity(page, zone);
        const during = await page.evaluate(() =>
          window.tecmonD02Harness.sample(),
        );
        expect(during.caches).toBeLessThanOrEqual(2);
        await returnCity(page, zone);
        expect(
          await page.evaluate(
            () => window.tecmonD02Harness.sample().transitions,
          ),
        ).toBe(before + 2);
        const roundTripMs = performance.now() - start;
        await exitWorld(page);
        cycles.push({ cycle: i, map: zone, roundTripMs });
        if (i % 10 === 0) await sample(i);
      }
      if (heapDir) {
        await page.waitForTimeout(10000);
        await sample(100, true);
      }
      expect(errors).toEqual([]);
    } finally {
      await writeFile(
        resolve(out, `ciclos-${renderer.toLowerCase()}.json`),
        JSON.stringify(
          {
            renderer,
            adapter,
            browserVersion: browser.version(),
            method:
              "Playwright headless, entrada e saída reais, direção via teclado e deltas de 50 ms em fixture isolada, CDP GC",
            count: cycles.length,
            samples,
            cycles,
            errors,
          },
          null,
          2,
        ),
      );
      await context.close();
    }
  });
}
