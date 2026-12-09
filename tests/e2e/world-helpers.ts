import { expect, type Page } from "@playwright/test";
import { resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { createServer } from "vite";
import { startServer } from "../../apps/server/src/runtime.js";
import type { MapId } from "../../packages/world-engine/src/map.js";

export async function serveWorld() {
  const backend = await startServer({ httpPort: 0, realtimePort: 0 });
  const web = await createServer({
    mode: "d02-test",
    root: resolve("apps/web"),
    server: {
      host: "127.0.0.1",
      port: 0,
      hmr: false,
      proxy: { "/api": backend.http },
    },
  });
  await web.listen();
  const url =
    "http://127.0.0.1:" + (web.httpServer?.address() as AddressInfo).port;
  return {
    url,
    backend,
    close: async () => {
      await web.close();
      await backend.close();
    },
  };
}

export type HarnessSample = {
  timers?: number;
  appearance?: Record<string, number>;
  scenes: number;
  caches: number;
  worldTextures: number;
  transitions: number;
  controls: number;
  effects: number;
  frames: number;
  position?: { x: number; y: number; gait: string; facing: string };
  mapId?: string;
  minute?: number;
  cameras?: { x: number; y: number };
};
type Harness = {
  advance: (frames: number) => void;
  hour: (h: number) => void;
  permission: (v: boolean) => void;
  sample: () => HarnessSample;
};
declare global {
  interface Window {
    tecmonD02Harness: Harness;
  }
}

export async function forceCanvas(page: Page) {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value(this: HTMLCanvasElement, id: string, options?: object) {
        return id.includes("webgl")
          ? null
          : Reflect.apply(get, this, [id, options]);
      },
    });
  });
}
export const worldMap = (page: Page) => page.getByTestId("world-map");
export const sceneCanvas = (page: Page) =>
  page.getByTestId("world-canvas").locator("canvas");
export async function enterWorld(page: Page) {
  await page.getByRole("button", { name: "Iniciar", exact: true }).click();
  await page.getByRole("button", { name: "Confirmar aparência" }).click();
  await expect(sceneCanvas(page)).toBeVisible();
  await expect(worldMap(page)).toHaveAttribute(
    "data-map",
    "eldoria-starter-town",
  );
}
export async function move(page: Page, key: string, frames: number) {
  await page.keyboard.down(key);
  try {
    await page.evaluate((n) => window.tecmonD02Harness.advance(n), frames);
  } finally {
    await page.keyboard.up(key);
  }
}
export const destinations = [
  "eldoria-route-01",
  "eldoria-route-02",
  "starter-home",
  "recovery-center",
  "workshop",
] as const;
export async function leaveCity(page: Page, destination: MapId) {
  if (destination === "eldoria-route-01") await move(page, "ArrowLeft", 45);
  else if (destination === "eldoria-route-02")
    await move(page, "ArrowRight", 45);
  else {
    if (destination === "starter-home") await move(page, "ArrowLeft", 16);
    if (destination === "workshop") await move(page, "ArrowRight", 16);
    await move(page, "ArrowUp", 32);
  }
  await expect(worldMap(page)).toHaveAttribute("data-map", destination);
  await expect(page.getByText("Carregando mapa…")).toHaveCount(0);
}
export async function returnCity(page: Page, destination: MapId) {
  const key = destination.startsWith("eldoria-route")
    ? "ArrowLeft"
    : "ArrowDown";
  await move(page, key, 14);
  await expect(worldMap(page)).toHaveAttribute(
    "data-map",
    "eldoria-starter-town",
  );
  await expect(page.getByText("Carregando mapa…")).toHaveCount(0);
}
export async function exitWorld(page: Page) {
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: "Sair para tela inicial" }).click();
  await expect(
    page.getByRole("heading", { name: "TECMON", exact: true }),
  ).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(0);
}
