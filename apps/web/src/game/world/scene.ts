import Phaser from "phaser";
import {
  atlasName,
  directions,
  fits,
  onPortal,
  startingMap,
  type MapDefinition,
  type MapId,
  type PortalDefinition,
  type SpawnPoint,
} from "@tecmon/world-engine/map";
import {
  advanceMovement,
  clockLabel,
  clockMinute,
  dayPhase,
  MovementKeys,
  type MovementState,
} from "@tecmon/world-engine/motion";
import { trainerSheet, type Appearance } from "./appearance.js";
import { loadWorldMap, type WorldMapAsset } from "./catalog.js";
import { bindWorldInput } from "./input.js";
import type { WorldConnection } from "./network.js";
import { RemotePlayers } from "./remote-players.js";
import type { GraphicsProfile } from "../graphics-profile.js";
import type { WorldControls, WorldHud, WorldSession } from "./session.js";

export const worldAtlasKey = "world-atlas";
type WorldOptions = {
  asset: WorldMapAsset;
  appearance: Appearance;
  network?: WorldConnection;
  profile: GraphicsProfile;
  session: WorldSession;
  signal: AbortSignal;
  reducedMotion: boolean;
  menu: () => void;
  observe: (state: WorldHud) => void;
  controls: (control: WorldControls) => void;
  ready: () => void;
  failed: (error: Error) => void;
};
type Display = {
  definitions: MapDefinition;
  tilemap: Phaser.Tilemaps.Tilemap;
  objects: Phaser.GameObjects.Image[];
  layers: (Phaser.Tilemaps.TilemapLayer | Phaser.Tilemaps.TilemapGPULayer)[];
  lights: Phaser.GameObjects.Image[];
  effects: {
    image: Phaser.GameObjects.Image;
    kind: "water" | "leaf" | "night";
    x: number;
    y: number;
  }[];
};
const illumination = [
  { from: 0, color: 0x12234f, alpha: 0.39 },
  { from: 300, color: 0x644f8b, alpha: 0.28 },
  { from: 420, color: 0xe7d19a, alpha: 0.04 },
  { from: 1020, color: 0xe3a56e, alpha: 0.17 },
  { from: 1140, color: 0x223969, alpha: 0.39 },
  { from: 1440, color: 0x12234f, alpha: 0.39 },
];
export const worldDiagnostics = {
  scenes: 0,
  caches: 0,
  worldTextures: 0,
  transitions: 0,
  controls: 0,
  effects: 0,
  frames: 0,
};

const closedWorldHarness = {
  sample: () => ({
    ...worldDiagnostics,
    timers: 0,
    remoteSprites: 0,
    remoteTextures: 0,
  }),
};

export function makeWorldScene(options: WorldOptions) {
  return class WorldScene extends Phaser.Scene {
    private display?: Display;
    private player!: Phaser.GameObjects.Sprite;
    private overlay!: Phaser.GameObjects.Rectangle;
    private position: MovementState = {
      x: 0,
      y: 0,
      facing: "south",
      gait: "idle",
    };
    private checkpoint?: SpawnPoint;
    private keys = new MovementKeys();
    private cameraPosition = { x: 0, y: 0 };
    private paused = false;
    private busy = false;
    private portal: PortalDefinition | undefined;
    private stopped = false;
    private lastHud = "";
    private notice?: string;
    private elapsed = 0;
    private profile = options.profile;
    private ambientElapsed = 0;
    private remotes?: RemotePlayers;
    private pendingMap?: MapId;
    private retryMapAt = 0;
    private mapCache = new Map<string, WorldMapAsset>();
    private transition?: Phaser.Time.TimerEvent;
    private deadline?: Phaser.Time.TimerEvent;

    constructor() {
      super("WorldScene");
    }

    create() {
      this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.cleanup, this);
      this.events.once(Phaser.Scenes.Events.DESTROY, this.cleanup, this);
      worldDiagnostics.scenes++;
      try {
        const atlas = this.textures.get(worldAtlasKey);
        for (let tile = 1; tile <= 32; tile++) {
          const offset = tile - 1;
          if (!atlas.has(String(tile)))
            atlas.add(
              String(tile),
              0,
              (offset % 8) * 18 + 1,
              Math.floor(offset / 8) * 18 + 1,
              16,
              16,
            );
        }
        // O Tilemap precisa da imagem inteira; os sprites usam frames nomeados.
        atlas.firstFrame = "__BASE";
        const sheet = trainerSheet(options.appearance);
        const trainer = this.textures.addCanvas("world-trainer", sheet);
        if (!trainer) throw new Error("Textura do treinador indisponível");
        for (let frame = 0; frame < 36; frame++)
          trainer.add(
            String(frame),
            0,
            (frame % 9) * 32,
            Math.floor(frame / 9) * 32,
            32,
            32,
          );
        const light = this.textures.createCanvas("world-light", 64, 64);
        if (!light) throw new Error("Textura de iluminação indisponível");
        const ctx = light.getContext();
        const fill = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
        fill.addColorStop(0, "rgba(255,218,142,.8)");
        fill.addColorStop(1, "rgba(255,198,104,0)");
        ctx.fillStyle = fill;
        ctx.fillRect(0, 0, 64, 64);
        light.refresh();
        worldDiagnostics.worldTextures = 3;
        this.player = this.add
          .sprite(0, 0, "world-trainer", 0)
          .setOrigin(0.5, 0.89);
        this.overlay = this.add
          .rectangle(0, 0, 480, 320)
          .setOrigin(0)
          .setScrollFactor(0)
          .setDepth(8500);
        const dark = this.cameras.main;
        dark.setBackgroundColor(0x101d2b);
        const start = options.asset.definition.spawns.find(
          (s) => s.id === "start",
        );
        if (!start) throw new Error("Ponto inicial ausente");
        this.mapCache.set(startingMap, options.asset);
        worldDiagnostics.caches = this.mapCache.size;
        this.swap(options.asset, start);
        if (options.network) this.remotes = new RemotePlayers(this);
        bindWorldInput(
          this.keys,
          options.signal,
          () => this.interact(),
          options.menu,
        );
        worldDiagnostics.controls++;
        options.controls({
          clearInput: () => this.keys.clear(),
          setProfile: (next) => {
            if (next === this.profile) return;
            this.profile = next;
            this.environment();
          },
          press: (id, direction) => {
            if (!this.paused && !this.busy) this.keys.press(id, direction);
          },
          run: (id) => {
            if (!this.paused && !this.busy) this.keys.run(id);
          },
          release: (id) => this.keys.release(id),
          pause: (next) => {
            this.paused = next;
            this.keys.clear();
          },
          interact: () => this.interact(),
          dismiss: () => {
            this.notice = undefined;
            this.publish();
          },
        });
        if (import.meta.env.MODE === "d02-test") {
          Object.assign(window, {
            tecmonD02Harness: {
              advance: (frames: number, delta = 50) => {
                for (let i = 0; i < Math.min(200, frames); i++)
                  this.update(0, delta);
              },
              pose: (x: number, y: number, facing: SpawnPoint["facing"]) => {
                if (!this.display || !fits(this.display.definitions, { x, y }))
                  throw new Error("Fixture: posição bloqueada");
                this.keys.clear();
                this.place({ id: "fixture", x, y, facing });
                this.camera(true);
                this.environment();
              },
              art: () => {
                this.sys.displayList.depthSort();
                const order = this.sys.displayList.list;
                const player = this.player;
                return {
                  frame: Number(player.frame.name),
                  player: order.indexOf(player),
                  remotes: order.flatMap((entry, index) =>
                    entry instanceof Phaser.GameObjects.Sprite &&
                    entry.texture.key.startsWith("remote-trainer-")
                      ? [
                          {
                            x: entry.x,
                            y: entry.y,
                            depth: entry.depth,
                            frame: Number(entry.frame.name),
                            order: index,
                          },
                        ]
                      : [],
                  ),
                  objects: this.display?.objects.map((item) => ({
                    x: item.x,
                    y: item.y,
                    frame: item.frame.name,
                    order: order.indexOf(item),
                  })),
                  layers: this.display?.layers.map((layer) => ({
                    name: layer.layer.name,
                    order: order.indexOf(layer),
                  })),
                  effects: this.display?.effects.map(({ image, kind }) => ({
                    kind,
                    x: image.x,
                    y: image.y,
                    alpha: image.alpha,
                    visible: image.visible,
                    texture: image.texture.key,
                    order: order.indexOf(image),
                  })),
                };
              },
              hour: (hour: number) => {
                if (Number.isFinite(hour))
                  options.session.minute = (((hour % 24) + 24) % 24) * 60;
              },
              permission: (value: boolean) => {
                options.session.permissions = { canRun: value };
              },
              sample: () => ({
                ...worldDiagnostics,
                ...this.remotes?.counts(),
                networkAck: options.network?.state?.self.ack,
                timers: Number(!!this.transition) + Number(!!this.deadline),
                appearance: { ...options.appearance },
                position: { ...this.position },
                mapId: this.display?.definitions.id,
                minute: options.session.minute,
                cameras: { x: this.cameraPosition.x, y: this.cameraPosition.y },
                profile: this.profile,
                visibleEffects:
                  this.display?.effects.filter(({ image }) => image.visible)
                    .length ?? 0,
                visibleLights:
                  this.display?.lights.filter((image) => image.visible)
                    .length ?? 0,
              }),
            },
          });
        }
        this.game.events.once(Phaser.Core.Events.POST_RENDER, options.ready);
      } catch (error) {
        queueMicrotask(() =>
          options.failed(
            error instanceof Error ? error : new Error("Falha no mapa inicial"),
          ),
        );
      }
    }

    private assemble(asset: WorldMapAsset): Display {
      const { definition, raw } = asset;
      const key = `world:${definition.id}:${definition.version}`;
      this.cacheTilemap(key, raw);
      const map = this.make.tilemap({ key });
      this.cacheStore().remove(key);
      const layers: (
        Phaser.Tilemaps.TilemapLayer | Phaser.Tilemaps.TilemapGPULayer
      )[] = [];
      const objects: Phaser.GameObjects.Image[] = [];
      const lights: Phaser.GameObjects.Image[] = [];
      const effects: Display["effects"] = [];
      try {
        const atlas = map.addTilesetImage(
          atlasName,
          worldAtlasKey,
          16,
          16,
          1,
          2,
        );
        if (!atlas) throw new Error("Tileset não associado ao mapa");
        for (const [index, name] of [
          "Ground",
          "GroundDetails",
          "DecorationBelow",
          "Overhead",
        ].entries()) {
          const layer = map.createLayer(name, atlas, 0, 0);
          if (!layer) throw new Error("Camada não carregada: " + name);
          layer.setDepth(name === "Overhead" ? 8000 : index);
          layers.push(layer);
        }
        for (const item of definition.objects) {
          objects.push(
            this.add
              .image(item.x, item.y, worldAtlasKey, String(item.tile))
              .setDepth(item.y + 16),
          );
        }
        for (const light of definition.lights) {
          const image = this.add
            .image(light.x, light.y - 4, "world-light")
            .setDepth(8501)
            .setDisplaySize(light.radius * 2, light.radius * 2);
          if (this.game.renderer.type === Phaser.WEBGL)
            image.setBlendMode(Phaser.BlendModes.ADD);
          lights.push(image);
        }
        for (const effect of definition.effects) {
          const tint =
            effect.effect === "water"
              ? 0xa4d3d4
              : effect.effect === "leaf"
                ? 0xd4cf8c
                : 0xe7e69c;
          const image = this.add
            .image(effect.x, effect.y, "world-light")
            .setDisplaySize(effect.effect === "water" ? 28 : 12, 8)
            .setTint(tint)
            .setDepth(8502);
          effects.push({
            image,
            kind: effect.effect,
            x: effect.x,
            y: effect.y,
          });
        }
        return {
          definitions: definition,
          tilemap: map,
          layers,
          objects,
          lights,
          effects,
        };
      } catch (error) {
        layers.forEach((layer) => layer.destroy());
        [...objects, ...lights, ...effects.map((item) => item.image)].forEach(
          (item) => item.destroy(),
        );
        map.destroy();
        throw error;
      }
    }

    private cacheStore() {
      return this.sys.cache.tilemap;
    }
    private cacheTilemap(key: string, data: unknown) {
      this.cacheStore().add(key, {
        format: Phaser.Tilemaps.Formats.TILED_JSON,
        data,
      });
    }

    private clearDisplay() {
      const previous = this.display;
      if (!previous) return;
      for (const object of previous.objects) object.destroy();
      for (const light of previous.lights) light.destroy();
      for (const effect of previous.effects) effect.image.destroy();
      previous.tilemap.destroy();
      this.display = undefined;
      worldDiagnostics.effects = 0;
    }

    private swap(asset: WorldMapAsset, spawn: SpawnPoint) {
      if (
        !fits(asset.definition, spawn) ||
        asset.definition.portals.some((portal) => onPortal(spawn, portal))
      ) {
        throw new Error("Checkpoint rejeitado");
      }
      const next = this.assemble(asset);
      this.clearDisplay();
      this.display = next;
      worldDiagnostics.effects = next.effects.length;
      this.checkpoint = spawn;
      this.place(spawn);
      this.portal = undefined;
      this.notice = undefined;
      this.camera(true);
      this.environment();
      this.publish();
    }

    private place(spawn: SpawnPoint) {
      this.position = {
        x: spawn.x,
        y: spawn.y,
        facing: spawn.facing,
        gait: "idle",
      };
      this.player.setPosition(spawn.x, spawn.y).setDepth(spawn.y + 16);
      this.player.setFrame(directions.indexOf(spawn.facing) * 9);
    }

    private camera(reset = false, delta = 0) {
      const { width, height } = this.display?.definitions.bounds ?? {
        width: 480,
        height: 320,
      };
      const clamp = (value: number, limit: number, view: number) =>
        limit <= view
          ? limit / 2
          : Math.min(limit - view / 2, Math.max(view / 2, value));
      const x = clamp(this.position.x, width, 480);
      const y = clamp(this.position.y, height, 320);
      const blend = reset ? 1 : 1 - Math.exp(-11 * delta);
      this.cameraPosition.x += (x - this.cameraPosition.x) * blend;
      this.cameraPosition.y += (y - this.cameraPosition.y) * blend;
      this.cameras.main.centerOn(
        Math.round(this.cameraPosition.x),
        Math.round(this.cameraPosition.y),
      );
    }

    private environment() {
      const view = this.display;
      if (!view) return;
      const economy = this.profile === "economy";
      this.ambientElapsed = 0;
      const minute = options.session.minute;
      const inside = view.definitions.profile === "interior";
      const hi = illumination.findIndex((i) => i.from > minute);
      const upper = illumination[Math.max(1, hi)];
      const lower = illumination[Math.max(0, hi - 1)];
      const fraction = (minute - lower.from) / (upper.from - lower.from);
      const tint = Phaser.Display.Color.Interpolate.ColorWithColor(
        Phaser.Display.Color.IntegerToColor(lower.color),
        Phaser.Display.Color.IntegerToColor(upper.color),
        100,
        Math.round(fraction * 100),
      );
      const tintCode = Phaser.Display.Color.GetColor(tint.r, tint.g, tint.b);
      const alpha = lower.alpha + (upper.alpha - lower.alpha) * fraction;
      this.overlay.setFillStyle(
        inside ? 0x775843 : tintCode,
        inside ? 0.1 : alpha,
      );
      const inView = (x: number, y: number) =>
        Math.abs(x - this.cameraPosition.x) < 285 &&
        Math.abs(y - this.cameraPosition.y) < 205;
      for (const [index, light] of view.lights.entries()) {
        const intensity = inside ? 0.48 : Math.max(0.08, (alpha - 0.13) * 2.2);
        light
          .setVisible((!economy || index % 2 === 0) && inView(light.x, light.y))
          .setAlpha(intensity);
      }
      for (const effect of view.effects) {
        const active =
          inView(effect.x, effect.y) &&
          !economy &&
          !options.reducedMotion &&
          (effect.kind !== "night" || dayPhase(minute) === "Noite");
        effect.image.setVisible(active);
        if (!active) continue;
        const age = this.elapsed;
        effect.image
          .setPosition(
            effect.x + Math.sin(age * 0.8) * 9,
            effect.y + Math.cos(age * 1.3) * 5,
          )
          .setAlpha(0.45 + Math.sin(age * 2) * 0.2);
      }
    }

    update(_time: number, delta: number) {
      const map = this.display?.definitions;
      if (!map || this.stopped) return;
      worldDiagnostics.frames++;
      const seconds = Math.min(delta / 1000, 0.05);
      if (options.network) {
        const network = options.network;
        const state = network.state;
        if (state && state.map !== map.id) this.loadNetworkMap(state.map);
        options.session.minute = network.minute() ?? options.session.minute;
        options.session.permissions.canRun = state?.self.canRun ?? false;
        this.elapsed += seconds;
        const input =
          !this.paused && !this.busy && !document.hidden
            ? this.keys.read()
            : { run: false };
        const predicted = network.step(map, input, seconds);
        if (predicted) {
          this.position = predicted;
          this.drawPlayer(network.rendered() ?? predicted);
        }
        this.remotes?.update(
          state?.map === map.id ? network.remotePlayers() : [],
          this.elapsed,
        );
      } else if (!this.paused && !document.hidden) {
        options.session.minute = clockMinute(options.session.minute, seconds);
        this.elapsed += seconds;
      }
      if (!options.network && !this.paused && !this.busy && !document.hidden) {
        if (!fits(map, this.position) && this.checkpoint)
          this.place(this.checkpoint);
        advanceMovement(
          this.position,
          this.keys.read(),
          seconds,
          map,
          options.session.permissions,
        );
        this.drawPlayer(this.position);
        const portal = map.portals.find((target) =>
          onPortal(this.position, target),
        );
        if (portal && portal !== this.portal) this.go(portal);
        this.portal = portal;
      }
      this.camera(false, seconds);
      this.ambientElapsed += seconds;
      if (this.profile === "normal" || this.ambientElapsed >= 0.125)
        this.environment();
      this.publish();
    }

    private drawPlayer({ x, y, facing, gait }: MovementState) {
      const frame =
        gait === "idle"
          ? 0
          : (gait === "run" ? 5 : 1) +
            (Math.floor(this.elapsed * (gait === "run" ? 12 : 8)) % 4);
      this.player
        .setPosition(Math.round(x), Math.round(y))
        .setDepth(y + 16)
        .setFrame(directions.indexOf(facing) * 9 + frame);
    }

    private rememberMap(asset: WorldMapAsset) {
      const id = asset.definition.id;
      this.mapCache.delete(id);
      this.mapCache.set(id, asset);
      if (this.mapCache.size > 2) {
        const first = this.mapCache.keys().next().value;
        if (first) this.mapCache.delete(first);
      }
      worldDiagnostics.caches = this.mapCache.size;
      worldDiagnostics.transitions++;
    }

    private loadNetworkMap(id: MapId) {
      if (this.pendingMap || performance.now() < this.retryMapAt) return;
      this.pendingMap = id;
      this.busy = true;
      this.keys.clear();
      const loaded = this.mapCache.get(id);
      void (loaded ? Promise.resolve(loaded) : loadWorldMap(id))
        .then((asset) => {
          if (this.stopped) return;
          const state = options.network?.state;
          if (!state || state.map !== id) return;
          this.swap(asset, { ...state.self, id: "server" });
          this.rememberMap(asset);
          if (!options.reducedMotion) this.cameras.main.fadeIn(220);
        })
        .catch(() => {
          if (this.stopped) return;
          this.notice =
            "Mapa indisponível. A posição no servidor foi preservada.";
          this.retryMapAt = performance.now() + 2000;
        })
        .finally(() => {
          this.pendingMap = undefined;
          if (!this.stopped) this.unlock();
        });
    }

    private go(portal: PortalDefinition) {
      if (portal.requires === "canRun" && !options.session.permissions.canRun) {
        this.notice = "A passagem exige a permissão de corrida.";
        return;
      }
      this.busy = true;
      const started = performance.now();
      this.keys.clear();
      this.publish();
      const fade = options.reducedMotion ? 0 : 220;
      if (fade) this.cameras.main.fadeOut(fade);
      const loaded = this.mapCache.get(portal.target);
      const promise = loaded
        ? Promise.resolve(loaded)
        : loadWorldMap(portal.target);
      const remaining = () => Math.max(0, fade - (performance.now() - started));
      let settled = false;
      const failed = () => {
        if (this.stopped || settled) return;
        settled = true;
        this.deadline?.remove(false);
        this.deadline = undefined;
        this.notice =
          "Mapa indisponível. Afaste-se da passagem para tentar novamente.";
        this.finishTransition(fade);
      };
      this.deadline = this.time.delayedCall(8000, failed);
      void promise
        .then((asset) => {
          if (this.stopped || settled) return;
          const spawn = asset.definition.spawns.find(
            (s) => s.id === portal.spawn,
          );
          if (!spawn) throw new Error("Spawn de destino ausente");
          settled = true;
          this.deadline?.remove(false);
          this.deadline = undefined;
          this.transition = this.time.delayedCall(remaining(), () => {
            if (this.stopped) return;
            try {
              this.swap(asset, spawn);
              this.rememberMap(asset);
            } catch {
              this.notice =
                "Mapa indisponível. Afaste-se da passagem para tentar novamente.";
            }
            this.finishTransition(fade);
          });
        })
        .catch(failed);
    }

    private finishTransition(fade: number) {
      if (fade) {
        this.cameras.main.resetFX();
        this.cameras.main.fadeIn(fade);
        this.transition = this.time.delayedCall(fade, () => this.unlock());
      } else this.unlock();
    }

    private unlock() {
      this.transition = undefined;
      this.busy = false;
      if (this.mapCache.size > 2) throw new Error("Cache de mapas excedido");
      this.keys.clear();
      this.publish();
    }

    private interact() {
      const map = this.display?.definitions;
      if (!map || this.busy || this.paused) return;
      const { x, y, facing } = this.position;
      const offset = {
        north: [0, -10],
        south: [0, 10],
        west: [-10, 0],
        east: [10, 0],
      }[facing];
      const item = map.interactions.find(
        (p) =>
          Math.hypot(p.x - x - offset[0], p.y - y - offset[1]) <= 14 &&
          Math.hypot(p.x - x, p.y - y) <= 22,
      );
      if (item) {
        this.keys.clear();
        this.notice = item.text;
        this.publish();
      }
    }

    private publish() {
      const asset = this.display?.definitions;
      if (!asset) return;
      const time = clockLabel(options.session.minute);
      const phase = dayPhase(options.session.minute);
      const stamp = `${asset.id}|${time}|${this.busy}|${this.notice}|${options.session.permissions.canRun}`;
      if (stamp === this.lastHud) return;
      this.lastHud = stamp;
      options.observe({
        name: asset.label,
        mapId: asset.id,
        version: asset.version,
        phase,
        time,
        busy: this.busy,
        renderer: this.game.renderer.type === Phaser.WEBGL ? "WebGL" : "Canvas",
        canRun: options.session.permissions.canRun,
        notice: this.notice,
      });
    }

    private cleanup() {
      if (this.stopped) return;
      this.stopped = true;
      this.transition?.remove(false);
      this.transition = undefined;
      this.deadline?.remove(false);
      this.deadline = undefined;
      this.keys.clear();
      this.remotes?.clear();
      this.clearDisplay();
      this.mapCache.clear();
      this.textures.remove("world-trainer");
      this.textures.remove("world-light");
      worldDiagnostics.scenes--;
      worldDiagnostics.caches = 0;
      worldDiagnostics.controls = 0;
      worldDiagnostics.worldTextures = 0;
      if (import.meta.env.MODE === "d02-test") {
        Object.assign(window, {
          tecmonD02Harness: closedWorldHarness,
        });
      }
    }
  };
}
