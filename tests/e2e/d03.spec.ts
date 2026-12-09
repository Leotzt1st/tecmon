import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { forceCanvas, sceneCanvas } from "./world-helpers.js";
import { serveMultiplayer, joinBrowser } from "./d03-helpers.js";

test("D03 três clientes gráficos, aparência, chat, sala e toque", async ({
  browser,
}) => {
  test.setTimeout(60000);
  const app = await serveMultiplayer();
  const contexts = [];
  try {
    const a = await browser.newContext({
      viewport: { width: 1280, height: 720 },
    });
    const b = await browser.newContext({
      viewport: { width: 1280, height: 720 },
    });
    const c = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    contexts.push(a, b, c);
    const [first, second, mobile] = await Promise.all([
      a.newPage(),
      b.newPage(),
      c.newPage(),
    ]);
    const errors: string[] = [];
    for (const page of [first, second, mobile])
      page.on("pageerror", (error) => errors.push(error.message));
    await forceCanvas(second);
    await forceCanvas(mobile);
    await joinBrowser(first, app.url, "Teste Um");
    await joinBrowser(second, app.url, "Teste Dois", "Canvas");
    await joinBrowser(mobile, app.url, "Teste Três", "Canvas", true);
    for (const page of [first, second, mobile]) {
      await expect(page.getByLabel("Multiplayer local")).toContainText(
        "3 no mapa",
      );
      await expect(page.getByLabel("Multiplayer local")).toContainText(
        "2 visíveis",
      );
      await expect
        .poll(() =>
          page.evaluate(() => window.tecmonD02Harness.sample().remoteSprites),
        )
        .toBe(2);
      await expect(page.getByLabel("Multiplayer local")).toContainText("RTT");
    }
    const mobileInput = mobile.getByRole("button", {
      name: "Direita",
      exact: true,
    });
    await mobileInput.scrollIntoViewIfNeeded();
    const box = (await mobileInput.boundingBox())!;
    const mobileSession = await c.newCDPSession(mobile);
    const pos = (page: Page) =>
      page.evaluate(() => window.tecmonD02Harness.sample().position!.x);
    await mobileSession.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: box.x + 10, y: box.y + 10 }],
    });
    await expect.poll(() => pos(mobile)).toBeGreaterThan(540);
    await mobileSession.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    await mobile.waitForTimeout(300);
    const before = await pos(mobile);
    await mobile.waitForTimeout(200);
    expect(await pos(mobile)).toBeCloseTo(before, 1);
    for (const page of [first, second, mobile])
      await page.getByRole("button", { name: "Abrir chat" }).click();
    await first
      .getByRole("textbox", { name: "Mensagem do mapa" })
      .fill("Teste sintético D03");
    const typedPosition = await pos(first);
    await first
      .getByRole("textbox", { name: "Mensagem do mapa" })
      .press("KeyA");
    await expect.poll(() => pos(first)).toBeCloseTo(typedPosition, 0);
    await first
      .getByRole("textbox", { name: "Mensagem do mapa" })
      .fill("Teste sintético D03");
    await first.getByRole("button", { name: "Enviar", exact: true }).click();
    await expect(
      second.getByRole("list", { name: "Mensagens do mapa" }),
    ).toContainText("Teste sintético D03");
    await expect(
      mobile.getByRole("list", { name: "Mensagens do mapa" }),
    ).toContainText("Teste Um");
    await second.getByRole("button", { name: "Silenciar Teste Um" }).click();
    await expect(
      second.getByRole("list", { name: "Mensagens do mapa" }),
    ).not.toContainText("Teste sintético D03");
    const evidence = process.env.D03_SCREENSHOTS;
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await first.screenshot({ path: join(evidence, "d03-webgl-chat.png") });
      await second.screenshot({ path: join(evidence, "d03-canvas.png") });
      await mobile.screenshot({
        path: join(evidence, "d03-mobile-emulado.png"),
      });
    }
    await first.getByRole("button", { name: "Fechar chat" }).click();
    await first.keyboard.down("ArrowLeft");
    await expect(first.getByTestId("world-map")).toHaveAttribute(
      "data-map",
      "eldoria-route-01",
      { timeout: 9000 },
    );
    await first.keyboard.up("ArrowLeft");
    await expect(first.getByLabel("Multiplayer local")).toContainText(
      "1 no mapa",
    );
    await expect(second.getByLabel("Multiplayer local")).toContainText(
      "2 no mapa",
    );
    await expect
      .poll(() =>
        second.evaluate(() => window.tecmonD02Harness.sample().remoteSprites),
      )
      .toBe(1);
    await first.getByRole("button", { name: "Abrir chat" }).click();
    await first
      .getByRole("textbox", { name: "Mensagem do mapa" })
      .fill("Somente nesta rota");
    await first.getByRole("button", { name: "Enviar", exact: true }).click();
    await expect(
      first.getByRole("list", { name: "Mensagens do mapa" }),
    ).toContainText("Somente nesta rota");
    await expect(
      second.getByRole("list", { name: "Mensagens do mapa" }),
    ).not.toContainText("Somente nesta rota");
    await first.getByRole("button", { name: "Menu", exact: true }).click();
    await first.getByRole("button", { name: "Sair para tela inicial" }).click();
    await expect(sceneCanvas(first)).toHaveCount(0);
    expect(errors).toEqual([]);
    console.log(
      "D03_GRAPHICS",
      JSON.stringify({
        renderers: ["WebGL", "Canvas", "Canvas"],
        mobileEmulated: true,
        world: app.backend.world(),
      }),
    );
  } finally {
    for (const context of contexts) await context.close();
    await app.close();
  }
});

test("D03 indisponibilidade e nome inválido antes de iniciar o motor", async ({
  page,
}) => {
  const app = await serveMultiplayer();
  try {
    await page.goto(app.url);
    await page.getByRole("button", { name: "Iniciar", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Nome temporário", exact: true })
      .fill("Admin");
    await page.getByRole("button", { name: "Confirmar aparência" }).click();
    await expect(page.getByRole("alert")).toContainText("inválida");
    await expect(sceneCanvas(page)).toHaveCount(0);
    await page.route("**/api/v1/world/guest", (route) => route.abort());
    await page
      .getByRole("textbox", { name: "Nome temporário", exact: true })
      .fill("Teste Offline");
    await page.getByRole("button", { name: "Confirmar aparência" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "Servidor indisponível",
    );
    await expect(sceneCanvas(page)).toHaveCount(0);
  } finally {
    await app.close();
  }
});
