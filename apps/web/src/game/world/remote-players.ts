import type Phaser from "phaser";
import { directions } from "@tecmon/world-engine/map";
import type { PublicPlayer } from "@tecmon/world-engine/realtime";
import { trainerSheet } from "./appearance.js";

type Entity = {
  sprite: Phaser.GameObjects.Sprite;
  label: Phaser.GameObjects.Text;
  texture: string;
};

export class RemotePlayers {
  private readonly entities = new Map<string, Entity>();
  private readonly textures = new Map<string, number>();
  constructor(private readonly scene: Phaser.Scene) {}

  update(players: PublicPlayer[], elapsed: number) {
    const seen = new Set<string>();
    for (const player of players) {
      seen.add(player.id);
      let entity = this.entities.get(player.id);
      if (!entity) {
        const texture =
          "remote-trainer-" + Object.values(player.appearance).join("-");
        const users = this.textures.get(texture) ?? 0;
        if (!users) {
          const resource = this.scene.textures.addCanvas(
            texture,
            trainerSheet(player.appearance),
          );
          if (!resource) continue;
          for (let frame = 0; frame < 36; frame++)
            resource.add(
              String(frame),
              0,
              (frame % 9) * 32,
              Math.floor(frame / 9) * 32,
              32,
              32,
            );
        }
        this.textures.set(texture, users + 1);
        entity = {
          texture,
          sprite: this.scene.add
            .sprite(0, 0, texture, "0")
            .setOrigin(0.5, 0.89),
          label: this.scene.add
            .text(0, 0, player.name, {
              fontSize: "10px",
              fontFamily: "sans-serif",
              color: "#fff",
              stroke: "#101c29",
              strokeThickness: 3,
            })
            .setOrigin(0.5, 1),
        };
        this.entities.set(player.id, entity);
      }
      const row = directions.indexOf(player.facing) * 9;
      const animation =
        player.gait === "idle"
          ? 0
          : (player.gait === "run" ? 5 : 1) +
            (Math.floor(elapsed * (player.gait === "run" ? 12 : 8)) % 4);
      entity.sprite
        .setPosition(Math.round(player.x), Math.round(player.y))
        .setDepth(player.y + 16)
        .setFrame(row + animation);
      entity.label
        .setPosition(Math.round(player.x), Math.round(player.y) - 26)
        .setDepth(8001 + Math.round(player.y) / 2048);
    }
    for (const [id, entity] of this.entities)
      if (!seen.has(id)) this.remove(id, entity);
  }

  private remove(id: string, entity: Entity) {
    entity.sprite.destroy();
    entity.label.destroy();
    const users = (this.textures.get(entity.texture) ?? 1) - 1;
    if (users) this.textures.set(entity.texture, users);
    else {
      this.textures.delete(entity.texture);
      this.scene.textures.remove(entity.texture);
    }
    this.entities.delete(id);
  }

  clear() {
    for (const [id, entity] of this.entities) this.remove(id, entity);
  }

  counts() {
    return {
      remoteSprites: this.entities.size,
      remoteTextures: this.textures.size,
    };
  }
}
