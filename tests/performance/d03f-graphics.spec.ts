import { expect, test, type Page } from "@playwright/test";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { freemem } from "node:os";
import { joinBrowser, serveMultiplayer } from "../e2e/d03-helpers.js";
import { forceCanvas, sceneCanvas } from "../e2e/world-helpers.js";

test("D03F estabilidade gráfica prolongada", async ({ browser }) => {
  const seconds = Number(process.env.D03F_GRAPHICS_SECONDS ?? 900);
  expect(seconds).toBeGreaterThan(0);
  test.setTimeout((seconds + 75) * 1000);
  const suffix = process.env.D03F_GRAPHICS_FINAL === "1" ? "-final" : "";
  const out = ".local/d03-final/evidence/graphics-" + seconds + suffix;
  await mkdir(out, { recursive: true });
  const application = await serveMultiplayer();
  const contexts = [];
  const pages: Page[] = [];
  const errors: string[] = [];
  const samples = out + "/samples.ndjson";
  const traffic = [0, 0, 0];
  const sizes = [0, 0, 0];
  let start = 0;
  let finished = 0;
  let count = 0;
  let cleanup = 0;
  let passed = false;
  const before = process.cpuUsage();
  await writeFile(samples, "");
  const memoryFloor = 2 * 1024 ** 3;
  try {
    expect(freemem()).toBeGreaterThan(memoryFloor);
    for (const [i, renderer] of ["WebGL", "WebGL", "Canvas"].entries()) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 720 },
      });
      contexts.push(context);
      const page = await context.newPage();
      pages.push(page);
      page.on("pageerror", (error) => errors.push(error.message));
      if (renderer === "Canvas") await forceCanvas(page);
      const cdp = await context.newCDPSession(page);
      const charge = (response: { payloadData: string; opcode: number }) =>
        Buffer.byteLength(
          response.payloadData,
          response.opcode === 2 ? "base64" : "utf8",
        );
      await cdp.send("Performance.enable");
      await cdp.send("Network.enable");
      cdp.on("Network.webSocketFrameReceived", ({ response }) => {
        traffic[i] += charge(response);
      });
      cdp.on("Network.webSocketFrameSent", ({ response }) => {
        sizes[i] += charge(response);
      });
      await page.addInitScript(() => {
        let last = 0;
        let frames = 0;
        const intervals = new Float64Array(2048);
        function frame(now: number) {
          if (last) intervals[frames++ % intervals.length] = now - last;
          last = now;
          requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
        Object.assign(window, {
          d03fFrames: () => {
            const sorted = intervals
              .slice(0, Math.min(frames, intervals.length))
              .sort();
            return {
              frames,
              p95: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null,
            };
          },
        });
      });
      await joinBrowser(
        page,
        application.url,
        "Gráfico Soak " + (i + 1),
        renderer,
        i > 0,
      );
    }
    const cdps = await Promise.all(
      pages.map(async (page) => {
        const session = await page.context().newCDPSession(page);
        await session.send("Performance.enable");
        return session;
      }),
    );
    for (const page of pages) {
      await expect(page.getByLabel("Multiplayer local")).toContainText(
        "3 no mapa",
      );
    }
    await pages[0].screenshot({ path: out + "/webgl.png" });
    await pages[2].screenshot({ path: out + "/canvas.png" });
    await pages[0].waitForTimeout(1000);
    start = performance.now();
    let nextAction = start;
    while (true) {
      const timeMs = performance.now() - start;
      const byMap = application.backend.world().activeByMap;
      expect(Object.values(byMap).reduce((sum, n) => sum + n, 0)).toBe(3);
      expect(application.backend.world().drops).toBe(0);
      const free = freemem();
      expect(free).toBeGreaterThan(memoryFloor);
      const clients = await Promise.all(
        pages.map(async (page, i) => ({
          dom: await cdps[i].send("Memory.getDOMCounters"),
          heap: (await cdps[i].send("Performance.getMetrics")).metrics.find(
            (entry) => entry.name === "JSHeapUsedSize",
          )?.value,
          view: await page.evaluate(() => {
            const world = window.tecmonD02Harness.sample();
            const frames = (
              window as unknown as { d03fFrames: () => unknown }
            ).d03fFrames();
            return {
              map: world.mapId,
              minute: world.minute,
              profile: world.profile,
              sprites: world.remoteSprites,
              textures: world.remoteTextures,
              frames,
              visibility: document.visibilityState,
            };
          }),
          receivedBytes: traffic[i],
          sentBytes: sizes[i],
          connectionText: await page
            .getByLabel("Multiplayer local")
            .getByRole("status")
            .textContent(),
        })),
      );
      expect(clients.every((item) => item.view.visibility === "visible")).toBe(
        true,
      );
      count++;
      const world = application.backend.world();
      await appendFile(
        samples,
        JSON.stringify({
          timeMs,
          free,
          clients,
          world,
          workerMemory: process.memoryUsage(),
          workerCpu: process.cpuUsage(before),
        }) + "\n",
      );
      if (timeMs >= seconds * 1000) break;
      if (performance.now() >= nextAction) {
        if (count === 1 && seconds > 20) {
          const explorer = pages[1];
          await explorer.keyboard.down("ArrowLeft");
          await expect(explorer.getByTestId("world-map")).toHaveAttribute(
            "data-map",
            "eldoria-route-01",
            { timeout: 8000 },
          );
          await explorer.keyboard.up("ArrowLeft");
          await explorer.screenshot({ path: out + "/portal.png" });
          await explorer.keyboard.down("ArrowLeft");
          await expect(explorer.getByTestId("world-map")).toHaveAttribute(
            "data-map",
            "eldoria-starter-town",
            { timeout: 8000 },
          );
          await explorer.keyboard.up("ArrowLeft");
        } else {
          await Promise.all(
            pages.map((page) =>
              page.keyboard.down(count % 2 ? "ArrowDown" : "ArrowUp"),
            ),
          );
          await pages[0].waitForTimeout(500);
          await Promise.all(
            pages.map((page) =>
              page.keyboard.up(count % 2 ? "ArrowDown" : "ArrowUp"),
            ),
          );
        }
        const speaker = pages[count % 3];
        await speaker.getByRole("button", { name: "Abrir chat" }).click();
        await speaker
          .getByRole("textbox", { name: "Mensagem do mapa" })
          .fill("Pulso gráfico sintético");
        await speaker
          .getByRole("button", { name: "Enviar", exact: true })
          .click();
        await expect(
          speaker.getByRole("list", { name: "Mensagens do mapa" }),
        ).toContainText("Pulso gráfico sintético");
        await speaker.getByRole("button", { name: "Fechar chat" }).click();
        await speaker
          .getByRole("button", { name: "Menu", exact: true })
          .click();
        await speaker.keyboard.press("Escape");
        nextAction = performance.now() + 25000;
      }
      await pages[0].waitForTimeout(
        Math.max(1, Math.min(5000, seconds * 1000 + start - performance.now())),
      );
    }
    finished = performance.now();
    expect(errors).toEqual([]);
    for (const page of pages) {
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      await page
        .getByRole("button", { name: "Sair para tela inicial" })
        .click();
      await expect(sceneCanvas(page)).toHaveCount(0);
    }
    await expect.poll(() => application.backend.world().sessions).toBe(0);
    cleanup = application.backend.world().sessions;
    passed = true;
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
    throw error;
  } finally {
    for (const context of contexts) await context.close();
    await application.close();
    const durationMs = start ? (finished || performance.now()) - start : 0;
    await writeFile(
      out + "/result.json",
      JSON.stringify(
        {
          seconds,
          durationMs,
          count,
          cleanup,
          errors,
          clients: 3,
          profiles: ["WebGL Normal", "WebGL Econômico", "Canvas Econômico"],
          independentContexts: true,
          sharedBrowser: true,
          valid: passed && durationMs >= seconds * 1000,
        },
        null,
        2,
      ),
    );
  }
});
