import type { Direction } from "../packages/world-engine/src/map.js";
import type { WorldState } from "../packages/world-engine/src/realtime.js";

export function actor(
  server: { http: string; realtime: string },
  name: string,
): Promise<{
  state: WorldState | null;
  direction: Direction | null;
  seq: number;
  control(): void;
  close(): Promise<void>;
}>;

export function cadence(call: () => void, period?: number): () => void;
export function until<T>(
  condition: () => T,
  label: string,
  timeout?: number,
): Promise<T>;
