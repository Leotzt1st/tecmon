import { mkdir, writeFile } from "node:fs/promises";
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
    const out = resolve(".local/d02/evidence/memory");
    await mkdir(out, { recursive: true });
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
    async function sample(cycle: number) {
      await client.send("HeapProfiler.collectGarbage");
      const dom = await client.send("Memory.getDOMCounters");
      const perf = await client.send("Performance.getMetrics");
      const { processInfo } = await root.send("SystemInfo.getProcessInfo");
      const resources = await page.evaluate(
        () => window.tecmonD02Harness?.sample() ?? null,
      );
      const canvases = await page.locator("canvas").count();
      const measure = {
        cycle,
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
