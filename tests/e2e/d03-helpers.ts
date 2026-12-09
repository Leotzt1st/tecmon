import { expect, type Page } from "@playwright/test";
import { createServer } from "vite";
import { resolve } from "node:path";
import {
  connect,
  createServer as createTcpServer,
  type AddressInfo,
  type Socket,
} from "node:net";
import { startServer } from "../../apps/server/src/runtime.js";
import type { DatabaseConfig } from "../../apps/server/src/database.js";
import { sceneCanvas } from "./world-helpers.js";

export async function serveMultiplayer(
  interruptible = false,
  clockFixture?: (elapsedSeconds: number) => number,
  database?: DatabaseConfig,
) {
  const backend = await startServer(
    { httpPort: 0, realtimePort: 0 },
    false,
    undefined,
    clockFixture,
    database,
  );
  let blocked = false;
  const sockets = new Set<Socket>();
  const interrupt = () => {
    for (const socket of sockets) socket.destroy();
  };
  const tcp = interruptible
    ? createTcpServer((client) => {
        if (blocked) {
          client.destroy();
          return;
        }
        const server = connect(
          Number(new URL(backend.realtime).port),
          "127.0.0.1",
        );
        for (const socket of [client, server]) {
          sockets.add(socket);
          socket.on("error", () => {
            client.destroy();
            server.destroy();
          });
          socket.on("close", () => {
            sockets.delete(socket);
            client.destroy();
            server.destroy();
          });
        }
        client.pipe(server).pipe(client);
      })
    : undefined;
  if (tcp) await new Promise<void>((done) => tcp.listen(0, "127.0.0.1", done));
  const endpoint = tcp
    ? "http://127.0.0.1:" + (tcp.address() as AddressInfo).port
    : backend.realtime;
  const web = await createServer({
    root: resolve("apps/web"),
    mode: "d02-test",
    server: {
      host: "127.0.0.1",
      port: 0,
      hmr: false,
      proxy: {
        "/api": backend.http,
        "/realtime": {
          target: endpoint,
          ws: true,
          rewrite: (path) => path.slice("/realtime".length),
        },
      },
    },
  });
  try {
    await web.listen();
    const url =
      "http://127.0.0.1:" + (web.httpServer!.address() as AddressInfo).port;
    backend.allowWebOrigin(url);
    return {
      url,
      backend,
      interrupt,
      blockNetwork(value: boolean) {
        blocked = value;
        if (value) interrupt();
      },
      close: async () => {
        interrupt();
        if (tcp) await new Promise<void>((done) => tcp.close(() => done()));
        try {
          await web.close();
        } finally {
          await backend.close();
        }
      },
    };
  } catch (error) {
    interrupt();
    tcp?.close();
    await backend.close();
    throw error;
  }
}

export async function joinBrowser(
  page: Page,
  url: string,
  name: string,
  renderer = "WebGL",
  economy = false,
) {
  await page.goto(url);
  if (economy) {
    await page.getByRole("button", { name: "Configurações" }).click();
    await page
      .getByRole("combobox", { name: "Perfil gráfico", exact: true })
      .selectOption("economy");
    await page.getByRole("button", { name: "Fechar", exact: true }).click();
  }
  await page.getByRole("button", { name: "Iniciar", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Nome temporário", exact: true })
    .fill(name);
  if (renderer === "Canvas")
    await page
      .getByRole("combobox", { name: "Cor da roupa", exact: true })
      .selectOption("3");
  await page.getByRole("button", { name: "Confirmar aparência" }).click();
  await expect(sceneCanvas(page)).toBeVisible({ timeout: 12000 });
  await expect(page.getByText(renderer, { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel("Multiplayer local")).toContainText("Conectado");
}
