import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdir, appendFile, writeFile } from "node:fs/promises";
import { openDatabase, stopDatabase } from "../../scripts/d04-db.mjs";
import { joinBrowser, serveMultiplayer } from "../e2e/d03-helpers.js";
import { forceCanvas, sceneCanvas } from "../e2e/world-helpers.js";

const evidence = ".local/d04/evidence/browser";
const delay = Number(process.env.TECMON_D04_GRAPHICS_SECONDS ?? 0);
let config, purpose, runtime;
test.beforeAll(async () => {
  purpose = "browser_" + randomBytes(6).toString("hex");
  config = await openDatabase(purpose);
  runtime = await serveMultiplayer(false, undefined, {
    port: config.port,
    database: config.database,
    password: config.runtime,
  });
  await mkdir(evidence, { recursive: true });
});
test.afterAll(async () => {
  try {
    await runtime?.close();
  } finally {
    if (config) stopDatabase(purpose);
  }
});
const button = (page, name) => page.getByRole("button", { name, exact: true });
const slot = (page, n) =>
  page.getByRole("region", { name: "Vaga " + n, exact: true });

async function account(page, credentials, register, economy = false) {
  await page.goto(runtime.url);
  if (register) await page.screenshot({ path: evidence + "/welcome.png" });
  if (economy) {
    await button(page, "Configurações").click();
    await page
      .getByRole("combobox", { name: "Perfil gráfico", exact: true })
      .selectOption("economy");
    await button(page, "Fechar").click();
  }
  await button(page, "Minha conta").click();
  if (register) {
    await expect(page.getByLabel("Senha", { exact: true })).toBeVisible();
    await page.screenshot({ path: evidence + "/login-empty.png" });
    await button(page, "Criar conta").click();
    await expect(page.getByLabel("Confirmar senha")).toBeVisible();
    await page.screenshot({ path: evidence + "/registration-empty.png" });
  }
  await page.getByLabel("Nome de usuário").fill(credentials.username);
  await page.getByLabel("Senha", { exact: true }).fill(credentials.password);
  if (register)
    await page.getByLabel("Confirmar senha").fill(credentials.password);
  await button(page, register ? "Cadastrar" : "Entrar").click();
  await expect(
    page.getByRole("heading", { name: "Seus treinadores" }),
  ).toBeVisible();
}
async function create(page, n) {
  await button(slot(page, n), "Criar treinador").click();
  await page.getByLabel("Nome do treinador").fill("Treinador Sintético");
  await button(page, "Confirmar aparência").click();
  await expect(button(slot(page, n), "Jogar")).toBeEnabled();
}
async function play(page, n) {
  await button(slot(page, n), "Jogar").click();
  await expect(sceneCanvas(page)).toBeVisible({ timeout: 15000 });
  await expect(page.getByLabel("Salvamento")).toContainText("Salvo");
}
test("D04 três clientes gráficos da mesma conta, desktop e toque emulado", async ({
  browser,
}) => {
  test.setTimeout((180 + delay) * 1000);
  const credentials = {
    username: "ContaGrafica",
    password: randomBytes(24).toString("base64url"),
  };
  const contexts = [
    await browser.newContext(),
    await browser.newContext(),
    await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    }),
  ];
  try {
    const [first, second, mobile] = await Promise.all(
      contexts.map((c) => c.newPage()),
    );
    await forceCanvas(mobile);
    await account(first, credentials, true);
    const browserCookie = (await contexts[0].cookies()).find(
      (cookie) => cookie.httpOnly,
    );
    expect(browserCookie?.sameSite).toBe("Strict");
    expect(await first.evaluate(() => document.cookie)).toBe("");
    await first.screenshot({ path: evidence + "/slots-empty.png" });
    await create(first, 1);
    await first.screenshot({ path: evidence + "/slot-first.png" });
    for (let n = 2; n <= 3; n++) await create(first, n);
    await first.screenshot({ path: evidence + "/slots.png" });
    await button(slot(first, 1), "Editar aparência").click();
    await expect(first.getByLabel("Nome do treinador")).toHaveCount(0);
    await first
      .getByRole("combobox", { name: "Estilo de cabelo", exact: true })
      .selectOption("2");
    await first
      .getByRole("combobox", { name: "Cor da roupa", exact: true })
      .selectOption("3");
    await first.screenshot({ path: evidence + "/cosmetic-edit.png" });
    await button(first, "Confirmar aparência").click();
    await expect(button(slot(first, 1), "Jogar")).toBeEnabled();
    await account(second, credentials, false, true);
    await account(mobile, credentials, false, true);
    await play(first, 1);
    await button(second, "Atualizar lista").click();
    await expect(button(slot(second, 1), "Jogar")).toBeDisabled();
    await second.screenshot({ path: evidence + "/slot-busy.png" });
    await play(second, 2);
    await expect(first.getByLabel("Multiplayer local")).toContainText(
      "2 no mapa",
    );
    await first.screenshot({ path: evidence + "/world-two-characters.png" });
    await play(mobile, 3);
    await expect(
      first.getByText("WebGL", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      second.getByText("WebGL", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      mobile.getByText("Canvas", { exact: true }).first(),
    ).toBeVisible();
    await expect(first.getByLabel("Multiplayer local")).toContainText(
      "3 no mapa",
    );
    await expect(second.getByLabel("Multiplayer local")).toContainText(
      "3 no mapa",
    );
    await expect(mobile.getByLabel("Multiplayer local")).toContainText(
      "3 no mapa",
    );
    await first.screenshot({ path: evidence + "/save-confirmed.png" });
    await first.keyboard.down("ArrowRight");
    await expect(first.getByLabel("Salvamento")).toContainText(
      "Alterações pendentes",
    );
    await first.keyboard.up("ArrowRight");
    await first.screenshot({ path: evidence + "/world-desktop.png" });
    await mobile.screenshot({ path: evidence + "/world-mobile-emulation.png" });
    await mobile.setViewportSize({ width: 844, height: 390 });
    await expect(sceneCanvas(mobile)).toBeVisible();
    const start = performance.now();
    const samples = evidence + "/graphics-" + delay + ".ndjson";
    await writeFile(samples, "");
    let cycle = 0;
    do {
      for (const p of [first, second, mobile])
        await expect(p.getByLabel("Multiplayer local")).toContainText(
          "Conectado",
        );
      const world = runtime.backend.world();
      expect(world.sessions).toBe(3);
      expect(world.persistent).toBe(3);
      await appendFile(
        samples,
        JSON.stringify({
          elapsedMs: performance.now() - start,
          world,
          memory: process.memoryUsage(),
        }) + "\n",
      );
      if (performance.now() - start >= delay * 1000) break;
      const key = cycle++ % 2 === 0 ? "ArrowDown" : "ArrowUp";
      for (const p of [first, second, mobile])
        await p.keyboard.press(key, { delay: 210 });
      await new Promise((done) => setTimeout(done, 5000));
    } while (true);
    console.log(
      JSON.stringify({
        activeGraphics: 3,
        sameAccount: true,
        elapsedMs: performance.now() - start,
        plannedSeconds: delay,
      }),
    );
    await first.keyboard.press("Escape");
    await button(first, "Sair para tela inicial").click();
    await button(first, "Sair da conta").click();
    await expect(
      first.getByRole("heading", { name: "Entrar na conta" }),
    ).toBeVisible();
    await expect(second.getByLabel("Multiplayer local")).toContainText(
      "Conectado",
    );
    await expect.poll(() => runtime.backend.world().sessions).toBe(2);
    if (delay === 0) {
      const guest = await contexts[0].newPage();
      await joinBrowser(guest, runtime.url, "Convidado Sintético");
      await expect(guest.getByLabel("Multiplayer local")).toContainText(
        "3 no mapa",
      );
      await guest.screenshot({ path: evidence + "/guest-and-accounts.png" });
    }
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
