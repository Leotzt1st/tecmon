import { expect, test } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { joinBrowser, serveMultiplayer } from "./d03-helpers.js";
import { forceCanvas, sceneCanvas } from "./world-helpers.js";

const output = ".local/d03-final/evidence/browser";
async function proof(name: string, data: object) {
  await mkdir(output, { recursive: true });
  await writeFile(output + "/" + name + ".json", JSON.stringify(data, null, 2));
}

test("D03F versão incompatível preserva o menu", async ({ page }) => {
  const app = await serveMultiplayer();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  let requests = 0;
  try {
    await page.route("**/api/v1/world/guest", (route) => {
      requests++;
      return route.continue({
        postData: JSON.stringify({ ...route.request().postDataJSON(), v: 99 }),
      });
    });
    await page.goto(app.url);
    await page.getByRole("button", { name: "Iniciar", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Nome temporário", exact: true })
      .fill("Versão Sintética");
    await page.getByRole("button", { name: "Confirmar aparência" }).click();
    await expect(page.getByRole("alert")).toHaveText("Protocolo incompatível.");
    await expect(sceneCanvas(page)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Confirmar aparência" }),
    ).toBeEnabled();
    expect(app.backend.world().sessions).toBe(0);
    expect(requests).toBe(1);
    const escape = page.getByRole("button", { name: "Cancelar", exact: true });
    await escape.click();
    await expect(
      page.getByRole("button", { name: "Iniciar", exact: true }),
    ).toBeVisible();
    await page.unroute("**/api/v1/world/guest");
    await forceCanvas(page);
    await joinBrowser(page, app.url, "Versão Corrigida", "Canvas");
    expect(pageErrors).toEqual([]);
    await proof("protocol", {
      pass: true,
      badRequests: requests,
      stackErrors: pageErrors.length,
      returnedToMenu: true,
      joinedAgain: true,
    });
  } finally {
    await page.close();
    await app.close();
  }
});

test("D03F chat durante queda e recuperação", async ({ browser }) => {
  const app = await serveMultiplayer(true);
  const context = await browser.newContext();
  const a = await context.newPage();
  const b = await context.newPage();
  try {
    for (const [i, page] of [a, b].entries()) {
      await forceCanvas(page);
      await joinBrowser(page, app.url, "Chat Sintético " + (i + 1), "Canvas");
      await page.getByRole("button", { name: "Abrir chat" }).click();
    }
    const input = a.getByRole("textbox", { name: "Mensagem do mapa" });
    const send = a.getByRole("button", { name: "Enviar", exact: true });
    const second = b.getByRole("list", { name: "Mensagens do mapa" });
    const baseline = app.backend.world().chats;
    app.blockNetwork(true);
    await expect(a.getByLabel("Multiplayer local")).toContainText(
      "Reconectando",
    );
    await input.fill("Rascunho sintético offline");
    await expect(send).toBeDisabled();
    await input.press("Enter");
    expect(app.backend.world().chats).toBe(baseline);
    await expect(second).not.toContainText("Rascunho sintético offline");
    app.blockNetwork(false);
    await expect
      .poll(() => app.backend.world().resumed, { timeout: 10000 })
      .toBe(2);
    await expect(a.getByLabel("Multiplayer local")).toContainText("Conectado");
    await expect(b.getByLabel("Multiplayer local")).toContainText("Conectado");
    await expect(input).toHaveValue("Rascunho sintético offline");
    expect(app.backend.world().chats).toBe(baseline);
    await input.fill("Envio sintético confirmado");
    await send.click();
    await expect(
      second.getByText("Envio sintético confirmado", { exact: false }),
    ).toHaveCount(1);
    await expect(second).toContainText("Chat Sintético 1");
    await b.getByRole("button", { name: "Silenciar Chat Sintético 1" }).click();
    await expect(second).not.toContainText("Envio sintético confirmado");
    expect(app.backend.world().chats).toBe(baseline + 1);
    await proof("chat-drop", {
      pass: true,
      offlineDeliveries: 0,
      automaticResends: 0,
      confirmedDeliveries: 1,
      recoveredSessions: 2,
      muted: true,
    });
  } finally {
    await context.close();
    await app.close();
  }
});

test("D03F expiração real do convidado no navegador", async ({ page }) => {
  test.setTimeout(155000);
  const app = await serveMultiplayer(true);
  try {
    await forceCanvas(page);
    await joinBrowser(page, app.url, "Expiração Gráfica", "Canvas");
    await page.getByRole("button", { name: "Abrir chat" }).click();
    await page
      .getByRole("textbox", { name: "Mensagem do mapa" })
      .fill("Mensagem Temporária");
    await page.getByRole("button", { name: "Enviar", exact: true }).click();
    await expect(
      page.getByRole("list", { name: "Mensagens do mapa" }),
    ).toContainText("Mensagem Temporária");
    const begin = performance.now();
    app.blockNetwork(true);
    await expect(page.getByLabel("Multiplayer local")).toContainText(
      "Reconectando",
    );
    await expect(page.getByLabel("Multiplayer local")).toContainText(
      "Sessão expirada",
      { timeout: 128000 },
    );
    const elapsedMs = performance.now() - begin;
    await expect.poll(() => app.backend.world().sessions).toBe(0);
    await expect(
      page.getByRole("list", { name: "Mensagens do mapa" }),
    ).toHaveText("");
    const stateCleared = await page.evaluate(
      () => window.tecmonD02Harness.sample().networkAck === undefined,
    );
    expect(stateCleared).toBe(true);
    await page.screenshot({ path: output + "/session-expired.png" });
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("button", { name: "Sair para tela inicial" }).click();
    await expect(sceneCanvas(page)).toHaveCount(0);
    app.blockNetwork(false);
    await joinBrowser(page, app.url, "Expiração Gráfica", "Canvas");
    expect(app.backend.world().resumed).toBe(0);
    await proof("ui-expiry", {
      pass: true,
      elapsedMs,
      oldStateCleared: stateCleared,
      freshNameReusable: true,
      oldResumptions: 0,
    });
  } finally {
    await page.close();
    await app.close();
  }
});

test("D03F relógio integrado atravessa meia-noite em salas distintas", async ({
  browser,
}) => {
  test.setTimeout(85000);
  let timing = 0;
  let midnightAnchor: number | undefined;
  const app = await serveMultiplayer(true, (elapsed) => {
    timing = elapsed;
    return midnightAnchor === undefined
      ? 480 + elapsed
      : 1436 + elapsed - midnightAnchor;
  });
  const context = await browser.newContext();
  const a = await context.newPage();
  const b = await context.newPage();
  try {
    for (const [i, page] of [a, b].entries()) {
      await forceCanvas(page);
      await joinBrowser(
        page,
        app.url,
        "Relógio Sintético " + (i + 1),
        "Canvas",
      );
    }
    await b.keyboard.down("ArrowLeft");
    try {
      await expect(b.getByTestId("world-map")).toHaveAttribute(
        "data-map",
        "eldoria-route-01",
        { timeout: 9000 },
      );
    } finally {
      await b.keyboard.up("ArrowLeft");
    }
    const time = (page: typeof a) =>
      page.evaluate(() => window.tecmonD02Harness.sample().minute!);
    midnightAnchor = timing;
    await expect
      .poll(
        async () => {
          const minute = await time(a);
          return minute >= 1439 && minute < 1440;
        },
        { timeout: 8000, intervals: [35] },
      )
      .toBe(true);
    const before = await Promise.all([time(a), time(b)]);
    expect(before[0]).toBeLessThan(1440);
    app.interrupt();
    await expect
      .poll(() => app.backend.world().resumed, { timeout: 8000 })
      .toBe(2);
    await expect.poll(() => time(a), { timeout: 8000 }).toBeLessThan(5);
    await expect.poll(() => time(b), { timeout: 8000 }).toBeLessThan(5);
    const after = await Promise.all([time(a), time(b)]);
    expect(Math.abs(after[0] - after[1])).toBeLessThan(0.5);
    await expect(a.getByText(/Noite/).first()).toBeVisible();
    await expect(b.getByText(/Noite/).first()).toBeVisible();
    await expect(b.getByTestId("world-map")).toHaveAttribute(
      "data-map",
      "eldoria-route-01",
    );
    await a.screenshot({ path: output + "/midnight.png" });
    await proof("clock", {
      pass: true,
      syntheticInitialMinute: 1436,
      before,
      after,
      differentMaps: true,
      resumes: 2,
      night: true,
    });
  } finally {
    await context.close();
    await app.close();
  }
});
