import type { Direction, WorldPosition } from "./map.js";
import { fits, type MapDefinition } from "@tecmon/world-engine/map";

export const speed = { walk: 80, run: 128 } as const;
export type MovementPermissions = { canRun: boolean };
export type MovementInput = { direction?: Direction; run: boolean };
export type MovementState = WorldPosition & {
  facing: Direction;
  gait: "idle" | "walk" | "run";
};
export const walkingOnly: Readonly<MovementPermissions> = Object.freeze({
  canRun: false,
});
const vectors: Record<Direction, readonly [number, number]> = {
  north: [0, -1],
  south: [0, 1],
  west: [-1, 0],
  east: [1, 0],
};

export class MovementKeys {
  private keys = new Map<string, Direction>();
  private runs = new Set<string>();
  press(id: string, direction: Direction) {
    if (!this.keys.has(id)) this.keys.set(id, direction);
  }
  run(id: string) {
    this.runs.add(id);
  }
  release(id: string) {
    this.keys.delete(id);
    this.runs.delete(id);
  }
  clear() {
    this.keys.clear();
    this.runs.clear();
  }
  read(): MovementInput {
    let direction: Direction | undefined;
    for (const value of this.keys.values()) direction = value;
    return { direction, run: this.runs.size > 0 };
  }
}

export function advanceMovement(
  state: MovementState,
  input: MovementInput,
  seconds: number,
  map: MapDefinition,
  permission: MovementPermissions,
) {
  state.gait = "idle";
  const direction = input.direction;
  if (!direction || !Number.isFinite(seconds) || seconds <= 0) return;
  state.facing = direction;
  const gait = permission.canRun && input.run ? "run" : "walk";
  const length = Math.min(seconds, 0.05) * speed[gait];
  const steps = Math.ceil(length / 2);
  const [dx, dy] = vectors[direction];
  for (let i = 0; i < steps; i++) {
    const next = {
      x: state.x + (dx * length) / steps,
      y: state.y + (dy * length) / steps,
    };
    if (!fits(map, next)) break;
    state.x = next.x;
    state.y = next.y;
    state.gait = gait;
  }
}

export const initialMinute = 480;
export const worldRate = 1;
export function clockMinute(minute: number, activeSeconds: number) {
  return (
    (minute + Math.max(0, Math.min(activeSeconds, 0.1)) * worldRate) % 1440
  );
}
export function dayPhase(minute: number) {
  if (minute < 300 || minute >= 1140) return "Noite";
  if (minute < 420) return "Amanhecer";
  if (minute < 1020) return "Dia";
  return "Entardecer";
}
export function clockLabel(minute: number) {
  const hh = Math.floor(minute / 60)
    .toString()
    .padStart(2, "0");
  const mm = Math.floor(minute % 60)
    .toString()
    .padStart(2, "0");
  return hh + ":" + mm;
}
