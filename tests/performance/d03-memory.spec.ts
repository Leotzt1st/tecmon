import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { forceCanvas, sceneCanvas } from "../e2e/world-helpers.js";
import { joinBrowser, serveMultiplayer } from "../e2e/d03-helpers.js";

for (const renderer of ["WebGL", "Canvas"] as const) {
  test("D03 50 entradas e saídas " + renderer, async ({ browser }) => {
    test.setTimeout(420000);
    const out = resolve(".local/d03/evidence/memory");
    await mkdir(out, { recursive: true });
    const app = await serveMultiplayer();
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      reducedMotion: "reduce",
    });
    const observer = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    const peer = await observer.newPage();
    const logs: unknown[] = [];
    let completed = 0;
    const errors: string[] = [];
    try {
      page.on("pageerror", (error) => errors.push(error.message));
      peer.on("pageerror", (error) => errors.push(error.message));
      if (renderer === "Canvas") await forceCanvas(page);
      await forceCanvas(peer);
      await joinBrowser(peer, app.url, "Vizinho de Teste", "Canvas");
      await page.goto(app.url);
      const cdp = await context.newCDPSession(page);
      await cdp.send("Performance.enable");
      async function snapshot(n: number) {
        await cdp.send("HeapProfiler.collectGarbage");
        const { metrics } = await cdp.send("Performance.getMetrics");
        const dom = await cdp.send("Memory.getDOMCounters");
        const canvases = await page.locator("canvas").count();
        const resources = await page.evaluate(
          () => window.tecmonD02Harness?.sample() ?? null,
        );
        const status = {
          cycle: n,
          heap: metrics.find((m) => m.name === "JSHeapUsedSize")?.value,
          canvases,
          dom,
          resources,
          server: app.backend.world(),
        };
        expect(canvases).toBe(0);
        if (n) {
          expect(resources).toMatchObject({
            scenes: 0,
            timers: 0,
            worldTextures: 0,
            remoteSprites: 0,
            remoteTextures: 0,
            caches: 0,
          });
        }
        logs.push(status);
      }
      await snapshot(0);
      for (let n = 1; n <= 50; n++) {
        await page
          .getByRole("button", { name: "Iniciar", exact: true })
          .click();
        await page
          .getByRole("textbox", { name: "Nome temporário", exact: true })
          .fill("Ciclo Gráfico " + n);
        await page.getByRole("button", { name: "Confirmar aparência" }).click();
        await expect(sceneCanvas(page)).toBeVisible();
        await expect(
          page.getByText(renderer, { exact: true }).first(),
        ).toBeVisible();
        await expect
          .poll(() =>
            page.evaluate(() => window.tecmonD02Harness.sample().remoteSprites),
          )
          .toBe(1);
        if (n % 10 === 0) {
          await page.keyboard.down("ArrowLeft");
          await expect(page.getByTestId("world-map")).toHaveAttribute(
            "data-map",
            "eldoria-route-01",
            { timeout: 8000 },
          );
          await page.keyboard.up("ArrowLeft");
          await expect
            .poll(() =>
              page.evaluate(
                () => window.tecmonD02Harness.sample().remoteSprites,
              ),
            )
            .toBe(0);
        }
        await page.getByRole("button", { name: "Menu", exact: true }).click();
        await page
          .getByRole("button", { name: "Sair para tela inicial" })
          .click();
        await expect(sceneCanvas(page)).toHaveCount(0);
        await expect.poll(() => app.backend.world().sessions).toBe(1);
        completed = n;
        if (n % 10 === 0) await snapshot(n);
      }
      expect(errors).toEqual([]);
      console.log(
        "D03_MEMORY",
        renderer,
        JSON.stringify({ completed, first: logs[0], last: logs.at(-1) }),
      );
    } finally {
      await writeFile(
        resolve(out, renderer.toLowerCase() + ".json"),
        JSON.stringify({ renderer, completed, logs, errors }, null, 2),
      );
      await context.close();
      await observer.close();
      await app.close();
    }
  });
}
