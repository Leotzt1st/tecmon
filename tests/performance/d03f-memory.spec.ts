import { expect, test } from "@playwright/test";
import { closeSync, openSync, writeSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { freemem } from "node:os";
import { forceCanvas, sceneCanvas } from "../e2e/world-helpers.js";
import { joinBrowser, serveMultiplayer } from "../e2e/d03-helpers.js";

const routes = [
  ["eldoria-route-01", "ArrowLeft", 520],
  ["eldoria-route-02", "ArrowRight", 520],
  ["starter-home", "ArrowUp", 456],
  ["recovery-center", "ArrowUp", 520],
  ["workshop", "ArrowUp", 584],
] as const;

for (const renderer of ["WebGL", "Canvas"] as const) {
  test("D03F 100 ciclos " + renderer, async ({ browser }) => {
    test.setTimeout(1200000);
    const root = ".local/d03-final";
    const output = root + "/evidence/memory";
    const privateHeap = root + "/private/heap";
    await mkdir(output, { recursive: true });
    await mkdir(privateHeap, { recursive: true });
    const app = await serveMultiplayer();
    const view = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      reducedMotion: "reduce",
    });
    const helper = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      reducedMotion: "reduce",
    });
    const page = await view.newPage();
    const peer = await helper.newPage();
    const data = {
      renderer,
      adapter: "",
      completed: 0,
      errors: [] as string[],
      maps: {} as Record<string, number>,
      samples: [] as unknown[],
      cleanup: -1,
    };
    const label = renderer.toLowerCase();
    let lastDom = 0;
    try {
      page.on("pageerror", (error) => data.errors.push(error.message));
      peer.on("pageerror", (error) => data.errors.push(error.message));
      if (renderer === "Canvas") await forceCanvas(page);
      await forceCanvas(peer);
      await joinBrowser(peer, app.url, "Vizinho Ciclos", "Canvas");
      await page.goto(app.url);
      const cdp = await view.newCDPSession(page);
      await cdp.send("Performance.enable");
      const marker = () =>
        page.evaluate(() => window.tecmonD02Harness?.sample());
      async function collect(cycle: number) {
        await cdp.send("HeapProfiler.collectGarbage");
        const dom = await cdp.send("Memory.getDOMCounters");
        const tree = await cdp.send("DOMSnapshot.captureSnapshot", {
          computedStyles: [],
        });
        const metrics = await cdp.send("Performance.getMetrics");
        const groups = [];
        for (const expression of [
          "window",
          "document",
          "document.getElementById('root')",
        ]) {
          const result = await cdp.send("Runtime.evaluate", {
            expression,
            objectGroup: "d03f-counters",
          });
          if (result.result.objectId) {
            const { listeners } = await cdp.send(
              "DOMDebugger.getEventListeners",
              { objectId: result.result.objectId },
            );
            const types: Record<string, number> = {};
            for (const { type } of listeners)
              types[type] = (types[type] ?? 0) + 1;
            groups.push({ expression, total: listeners.length, types });
          }
        }
        await cdp.send("Runtime.releaseObjectGroup", {
          objectGroup: "d03f-counters",
        });
        if (
          [0, 10, 50, 100].includes(cycle) ||
          Math.abs(dom.nodes - lastDom) > 60
        ) {
          const file = openSync(
            privateHeap + "/" + label + "-" + cycle + ".heapsnapshot",
            "w",
          );
          const chunk = ({ chunk }: { chunk: string }) => {
            writeSync(file, chunk);
          };
          cdp.on("HeapProfiler.addHeapSnapshotChunk", chunk);
          try {
            await cdp.send("HeapProfiler.takeHeapSnapshot", {
              reportProgress: false,
            });
          } finally {
            cdp.off("HeapProfiler.addHeapSnapshotChunk", chunk);
            closeSync(file);
          }
        }
        lastDom = dom.nodes;
        const resources = await marker();
        const canvases = await page.locator("canvas").count();
        expect(canvases).toBe(0);
        if (cycle)
          expect(resources).toMatchObject({
            scenes: 0,
            worldTextures: 0,
            remoteSprites: 0,
            remoteTextures: 0,
            caches: 0,
            timers: 0,
            controls: 0,
          });
        data.samples.push({
          cycle,
          dom,
          groups,
          canvases,
          resources,
          pageNodes: tree.documents.map(
            (document) => document.nodes.nodeType?.length ?? 0,
          ),
          heap: metrics.metrics.find((item) => item.name === "JSHeapUsedSize")
            ?.value,
          server: app.backend.world(),
          memoryFree: freemem(),
        });
      }
      await collect(0);
      for (let cycle = 1; cycle <= 100; cycle++) {
        expect(freemem()).toBeGreaterThan(2 * 1024 ** 3);
        await page
          .getByRole("button", { name: "Iniciar", exact: true })
          .click();
        await page
          .getByRole("textbox", { name: "Nome temporário", exact: true })
          .fill("Ciclo Gráfico " + cycle);
        await page.getByRole("button", { name: "Confirmar aparência" }).click();
        await expect(sceneCanvas(page)).toBeVisible();
        await expect(
          page.getByText(renderer, { exact: true }).first(),
        ).toBeVisible();
        await expect.poll(async () => (await marker())?.remoteSprites).toBe(1);
        if (cycle === 1) {
          data.adapter = await sceneCanvas(page).evaluate(
            (element: HTMLCanvasElement, canvas) => {
              if (canvas)
                return element.getContext("2d") ? "Canvas 2D" : "indisponível";
              const gl = element.getContext("webgl");
              const ext = gl?.getExtension("WEBGL_debug_renderer_info");
              return gl
                ? ext
                  ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
                  : "WebGL, adaptador não reportado"
                : "indisponível";
            },
            renderer === "Canvas",
          );
          expect(data.adapter).not.toBe("indisponível");
        }
        const [map, direction, align] = routes[(cycle - 1) % routes.length];
        if (align !== 520) {
          const horizontal = async () =>
            ((await marker())?.position?.x ?? 520) - align;
          for (let attempt = 0; attempt < 5; attempt++) {
            const offset = await horizontal();
            if (Math.abs(offset) <= 6) break;
            const sign = Math.sign(offset);
            const key = sign > 0 ? "ArrowLeft" : "ArrowRight";
            await page.keyboard.down(key);
            try {
              await expect
                .poll(async () => (await horizontal()) * sign, {
                  intervals: [16],
                })
                .toBeLessThanOrEqual(2);
            } finally {
              await page.keyboard.up(key);
            }
            await page.waitForTimeout(150);
          }
          expect(Math.abs(await horizontal())).toBeLessThanOrEqual(6);
        }
        await page.keyboard.down(direction);
        try {
          await expect(page.getByTestId("world-map")).toHaveAttribute(
            "data-map",
            map,
            { timeout: 8000 },
          );
        } finally {
          await page.keyboard.up(direction);
        }
        await expect.poll(async () => (await marker())?.remoteSprites).toBe(0);
        data.maps[map] = (data.maps[map] ?? 0) + 1;
        if (cycle === 1)
          await page.screenshot({ path: output + "/" + label + "-ciclo.png" });
        await page.getByRole("button", { name: "Menu", exact: true }).click();
        await page
          .getByRole("button", { name: "Sair para tela inicial" })
          .click();
        await expect(sceneCanvas(page)).toHaveCount(0);
        await expect.poll(() => app.backend.world().sessions).toBe(1);
        data.completed = cycle;
        if (cycle % 10 === 0) await collect(cycle);
      }
      expect(data.errors).toEqual([]);
      await peer.getByRole("button", { name: "Menu", exact: true }).click();
      await peer
        .getByRole("button", { name: "Sair para tela inicial" })
        .click();
      await expect.poll(() => app.backend.world().sessions).toBe(0);
      data.cleanup = app.backend.world().sessions;
    } catch (error) {
      data.errors.push(error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      await view.close();
      await helper.close();
      await app.close();
      await writeFile(
        output + "/" + label + "-cycles.json",
        JSON.stringify(data, null, 2),
      );
    }
  });
}
