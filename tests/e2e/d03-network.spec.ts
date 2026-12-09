import { expect, test } from "@playwright/test";
import { serveMultiplayer, joinBrowser } from "./d03-helpers.js";

test("D03 N7 descarte lógico e N6 reconexão real do cliente gráfico", async ({
  page,
}) => {
  const app = await serveMultiplayer(true);
  let skipUntil = 0;
  let dropped = 0;
  try {
    await page.routeWebSocket(/\/realtime\//, (route) => {
      const upstream = route.connectToServer();
      upstream.onMessage((message) => {
        if (performance.now() < skipUntil) {
          dropped++;
          return;
        }
        route.send(message);
      });
    });
    await joinBrowser(page, app.url, "Teste Rede");
    const state = () => page.evaluate(() => window.tecmonD02Harness.sample());
    const before = (await state()).networkAck!;
    skipUntil = performance.now() + 320;
    await page.keyboard.down("ArrowDown");
    await expect
      .poll(async () => (await state()).networkAck)
      .toBeGreaterThan(before + 7);
    await page.keyboard.up("ArrowDown");
    expect(dropped).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("button", { name: "Sair para tela inicial" }).click();
    await expect.poll(() => app.backend.world().sessions).toBe(0);
    const live = await page.context().newPage();
    await joinBrowser(live, app.url, "Teste Reconexão");
    await live.keyboard.down("ArrowDown");
    const liveState = () =>
      live.evaluate(() => window.tecmonD02Harness.sample());
    await expect
      .poll(async () => (await liveState()).position?.y)
      .toBeGreaterThan(404);
    await live.keyboard.up("ArrowDown");
    await live.waitForTimeout(300);
    const position = (await liveState()).position!;
    app.interrupt();
    await expect
      .poll(() => app.backend.world().resumed, { timeout: 10000 })
      .toBe(1);
    await expect(live.getByLabel("Multiplayer local")).toContainText(
      "Conectado",
    );
    await expect
      .poll(async () => (await liveState()).position?.y)
      .toBeCloseTo(position.y, 0);
    console.log(
      "D03_NETWORK",
      JSON.stringify({
        dropped,
        position: { x: position.x, y: position.y },
        preserved: true,
        resumed: app.backend.world().resumed,
      }),
    );
    await live.getByRole("button", { name: "Menu", exact: true }).click();
    await live.getByRole("button", { name: "Sair para tela inicial" }).click();
    await expect.poll(() => app.backend.world().sessions).toBe(0);
  } finally {
    await app.close();
  }
});
