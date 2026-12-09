import Phaser from "phaser";
import type { GameOptions, Renderer } from "./bridge.js";
import { atlasAsset, startingMap } from "@tecmon/world-engine/map";
import type { WorldMapAsset } from "./world/catalog.js";

const landscape = "/art/foundation.png";
class AssetError extends Error {}

export async function bootGame(options: GameOptions) {
  const { signal, update } = options;
  try {
    let content: WorldContent | undefined;
    if (options.world) {
      try {
        const [scene, catalog] = await Promise.all([
          import("./world/scene.js"),
          import("./world/catalog.js"),
        ]);
        content = { scene, asset: await catalog.loadWorldMap(startingMap) };
        if (signal.aborted) return;
      } catch {
        throw new AssetError("Mapa inicial indisponível");
      }
    }
    if (options.preference === "auto") {
      try {
        await mount("WebGL", false, options, content);
        return;
      } catch (error) {
        if (signal.aborted || error instanceof AssetError) throw error;
      }
    }
    await mount("Canvas", options.preference === "auto", options, content);
  } catch (error) {
    if (!signal.aborted) {
      update({
        phase: "error",
        reason: error instanceof AssetError ? "asset" : "initialization",
      });
    }
  }
}

type WorldContent = {
  scene: typeof import("./world/scene.js");
  asset: WorldMapAsset;
};

function mount(
  renderer: Renderer,
  fallback: boolean,
  options: GameOptions,
  content?: WorldContent,
) {
  const { host, signal, update, reducedMotion } = options;
  const canvas = document.createElement("canvas");
  const gl =
    renderer === "WebGL"
      ? canvas.getContext("webgl", {
          alpha: false,
          antialias: false,
          depth: true,
          stencil: true,
        })
      : null;
  if (renderer === "WebGL" ? !gl : !canvas.getContext("2d")) {
    return Promise.reject(new Error("Contexto gráfico indisponível"));
  }
  canvas.setAttribute(
    "aria-label",
    content ? "Mundo de Tecmon" : "Cena gráfica de fundação",
  );
  canvas.setAttribute("role", "img");
  return new Promise<void>((resolve, reject) => {
    let game: Phaser.Game | undefined;
    let stopped = false;
    let ready = false;
    const timer = window.setTimeout(
      () => fail(new Error("Tempo limite do motor")),
      10000,
    );

    function stop() {
      if (stopped) return;
      stopped = true;
      window.clearTimeout(timer);
      canvas.removeEventListener("webglcontextlost", contextLost);
      signal.removeEventListener("abort", abort);
      try {
        if (game?.isBooted) {
          // Phaser 4.2.1 não libera o TileSprite auxiliar do gerenciador de texturas.
          game.textures.tileSprite?.destroy();
          game.destroy(true);
          // O encerramento também deve ocorrer em uma aba cujo loop esteja suspenso.
          game.step(performance.now(), 0);
        }
      } finally {
        canvas.remove();
        if (gl && !gl.isContextLost())
          gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    }
    function fail(error: Error) {
      try {
        stop();
      } finally {
        reject(error);
      }
    }
    function abort() {
      fail(new DOMException("Motor encerrado", "AbortError"));
    }
    function contextLost(event: Event) {
      event.preventDefault();
      queueMicrotask(() => {
        if (stopped) return;
        if (ready) {
          stop();
          update({ phase: "error", reason: "context" });
        } else {
          fail(new Error("Contexto WebGL perdido na inicialização"));
        }
      });
    }

    function markReady() {
      if (stopped) return;
      const actual = game?.renderer.type === Phaser.WEBGL ? "WebGL" : "Canvas";
      if (actual !== renderer) {
        queueMicrotask(() => fail(new Error("Renderizador inesperado")));
        return;
      }
      window.clearTimeout(timer);
      ready = true;
      update({ phase: "ready", renderer: actual, fallback });
      resolve();
    }

    const worldScene =
      content && options.world
        ? content.scene.makeWorldScene({
            ...options.world,
            asset: content.asset,
            signal,
            reducedMotion,
            ready: markReady,
            failed: () => fail(new AssetError("Falha ao criar a exploração")),
          })
        : undefined;

    class BootScene extends Phaser.Scene {
      constructor() {
        super("BootScene");
      }
      create() {
        this.scene.start("PreloadScene");
      }
    }
    class PreloadScene extends Phaser.Scene {
      constructor() {
        super("PreloadScene");
      }
      preload() {
        this.load.on("progress", (progress: number) => {
          if (!signal.aborted) update({ phase: "loading", progress });
        });
        this.load.once("loaderror", () =>
          queueMicrotask(() =>
            fail(new AssetError("Falha ao carregar a arte")),
          ),
        );
        if (content) this.load.image(content.scene.worldAtlasKey, atlasAsset);
        else this.load.image("foundation", landscape);
      }
      create() {
        if (
          content &&
          worldScene &&
          this.textures.exists(content.scene.worldAtlasKey)
        )
          this.scene.start("WorldScene");
        else if (this.textures.exists("foundation"))
          this.scene.start("FoundationScene");
      }
    }
    class FoundationScene extends Phaser.Scene {
      constructor() {
        super("FoundationScene");
      }
      create() {
        this.add.image(240, 160, "foundation").setDisplaySize(480, 320);
        this.add
          .rectangle(244, 161, 20, 20, 0x142438)
          .setStrokeStyle(2, 0xd6b46a);
        const mark = this.add.rectangle(244, 161, 8, 8, 0x67d5c4);
        if (!reducedMotion)
          this.tweens.add({
            targets: mark,
            alpha: 0.45,
            duration: 1100,
            yoyo: true,
            repeat: -1,
          });
        this.game.events.once(Phaser.Core.Events.POST_RENDER, markReady);
      }
    }

    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    if (gl) canvas.addEventListener("webglcontextlost", contextLost);
    try {
      game = new Phaser.Game({
        type: renderer === "WebGL" ? Phaser.WEBGL : Phaser.CANVAS,
        width: 480,
        height: 320,
        parent: host,
        canvas,
        pixelArt: true,
        autoFocus: false,
        input: { keyboard: false, mouse: false, touch: false, gamepad: false },
        audio: { noAudio: true },
        banner: false,
        scale: { mode: Phaser.Scale.NONE },
        callbacks: {
          preBoot: (instance) => {
            game = instance;
          },
        },
        scene: [BootScene, PreloadScene, worldScene ?? FoundationScene],
      });
    } catch (error) {
      fail(error instanceof Error ? error : new Error("Falha no Phaser"));
    }
  });
}
