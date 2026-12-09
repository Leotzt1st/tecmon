import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let endpoint: string;

test.beforeAll(async () => {
  server = await createServer({
    root: resolve("apps/web"),
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string")
    throw new Error("Porta Vite indisponível");
  endpoint = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await server?.close();
  if (server?.httpServer?.listening) throw new Error("Vite ainda está ouvindo");
});

test("React, Phaser Canvas, geometria, resize e encerramento", async ({
  page,
}) => {
  await page.setViewportSize({ width: 760, height: 540 });
  await page.goto(endpoint + "/d00.html");
  await expect(
    page.getByRole("heading", { name: "Diagnóstico TECMON D00" }),
  ).toBeVisible();
  const canvas = page.locator("canvas");
  await expect(canvas).toBeVisible();
  await expect
    .poll(() =>
      canvas.evaluate((element: HTMLCanvasElement) =>
        Array.from(
          element.getContext("2d")?.getImageData(48, 48, 1, 1).data ?? [],
        ),
      ),
    )
    .toEqual([38, 162, 105, 255]);
  await page.setViewportSize({ width: 520, height: 540 });
  await expect(canvas).toHaveAttribute("width", "504");
  await page.getByRole("button", { name: "Encerrar canvas" }).click();
  await expect(canvas).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText("Canvas encerrado");
});
