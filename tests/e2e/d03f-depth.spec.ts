import { expect, test } from "@playwright/test";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { actor, cadence, until } from "../../scripts/d03-harness.mjs";
import { advanceMovement } from "../../packages/world-engine/src/motion.js";
import {
  onPortal,
  validateMap,
  type Direction,
  type MapId,
} from "../../packages/world-engine/src/map.js";
import { joinBrowser, serveMultiplayer } from "./d03-helpers.js";
import { forceCanvas } from "./world-helpers.js";

const city = "eldoria-starter-town";
const home = "starter-home";
const directions = ["north", "south", "west", "east"] as const;
const key = ({ x, y }: { x: number; y: number }) => x + ":" + y;
async function readMap(id: MapId) {
  return validateMap(
    JSON.parse(await readFile("game-data/maps/" + id + ".json", "utf8")),
    id,
  );
}

test("D03F profundidade remota nos dois renderizadores", async ({
  browser,
}) => {
  test.setTimeout(90000);
  const app = await serveMultiplayer();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });
  const main = await context.newPage();
  const canvas = await context.newPage();
  const root = ".local/d03-final/evidence/browser";
  await mkdir(root, { recursive: true });
  let remote: Awaited<ReturnType<typeof actor>> | undefined;
  try {
    await joinBrowser(main, app.url, "Vista WebGL");
    await forceCanvas(canvas);
    await joinBrowser(canvas, app.url, "Vista Canvas", "Canvas");
    remote = await actor(app.backend, "Jogador Profundidade");
    const peer = remote;
    const art = (page: typeof main) =>
      page.evaluate(() => window.tecmonD02Harness.art());
    const views = [main, canvas];
    const rows: object[] = [];
    for (const page of views) {
      await expect.poll(async () => (await art(page)).remotes.length).toBe(2);
      const overlapping = (await art(page)).remotes;
      expect(overlapping.every((p) => p.x === 520 && p.y === 392)).toBe(true);
    }
    async function input(direction: Direction) {
      peer.direction = direction;
      peer.control();
      await until(
        () => peer.state?.self.ack === peer.seq,
        "Posição da amostra de profundidade",
      );
    }
    async function moveTo(id: MapId, x: number, y: number) {
      const map = await readMap(id);
      const vertex = peer.state!.self;
      const q = [{ p: vertex, path: [] as Direction[] }];
      const seen = new Set([key(vertex)]);
      for (const { p, path } of q) {
        if (p.x === x && p.y === y) {
          for (const step of path) await input(step);
          return;
        }
        for (const direction of directions) {
          const next = { ...p };
          advanceMovement(next, { direction, run: false }, 0.05, map, {
            canRun: false,
          });
          const k = key(next);
          if (
            seen.has(k) ||
            map.portals.some((portal) => onPortal(next, portal))
          )
            continue;
          seen.add(k);
          q.push({ p: next, path: [...path, direction] });
        }
      }
      throw Error("Ponto visual inacessível em mapa real: " + x + "," + y);
    }
    async function samples(
      label: string,
      x: number,
      y: number,
      objectX: number,
      objectY: number,
    ) {
      const stage = [];
      for (const [i, page] of views.entries()) {
        await expect
          .poll(async () =>
            (await art(page)).remotes.some((p) => p.x === x && p.y === y),
          )
          .toBe(true);
        const data = await art(page);
        const sprite = data.remotes.find((p) => p.x === x && p.y === y)!;
        const overhead = data.layers.find(
          (layer) => layer.name === "Overhead",
        )!;
        const object = data.objects.find(
          (item) => item.x === objectX && item.y === objectY,
        );
        expect(sprite.depth).toBeCloseTo(y + 16, 0);
        expect(sprite.order).toBeLessThan(overhead.order);
        if (objectX) expect(object).toBeDefined();
        if (object)
          expect(Math.sign(sprite.order - object.order)).toBe(
            Math.sign(y - objectY),
          );
        stage.push({
          renderer: i ? "Canvas" : "WebGL",
          sprite,
          overhead,
          object: object ?? null,
        });
        await page.screenshot({
          path: root + "/depth-" + label + "-" + i + ".png",
        });
      }
      rows.push({ label, stage });
    }
    await moveTo(city, 664, 296);
    await samples("arvore-atras", 664, 296, 680, 312);
    await moveTo(city, 664, 328);
    await samples("arvore-frente", 664, 328, 680, 312);
    await moveTo(city, 464, 316);
    await samples("construcao", 464, 316, 0, 0);
    await moveTo(city, 456, 320);
    peer.direction = "north";
    const stop = cadence(() => peer.control());
    try {
      await until(() => peer.state?.map === home, "Porta da casa");
    } finally {
      stop();
    }
    for (const page of views) {
      await page.keyboard.down("ArrowLeft");
      try {
        await expect
          .poll(
            () =>
              page.evaluate(() => window.tecmonD02Harness.sample().position!.x),
            { intervals: [16] },
          )
          .toBeLessThanOrEqual(458);
      } finally {
        await page.keyboard.up("ArrowLeft");
      }
      await page.keyboard.down("ArrowUp");
      try {
        await expect(page.getByTestId("world-map")).toHaveAttribute(
          "data-map",
          home,
          { timeout: 8000 },
        );
      } finally {
        await page.keyboard.up("ArrowUp");
      }
    }
    await moveTo(home, 152, 120);
    await samples("movel", 152, 120, 152, 104);
    await writeFile(
      root + "/remote-depth.json",
      JSON.stringify(
        {
          pass: true,
          actualBrowserContexts: 1,
          actualGraphicClients: 2,
          syntheticSdkMover: 1,
          overlapAtSpawn: true,
          rows,
        },
        null,
        2,
      ),
    );
  } finally {
    await remote?.close();
    await context.close();
    await app.close();
  }
});
