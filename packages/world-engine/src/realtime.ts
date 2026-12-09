import {
  directions,
  isMapId,
  type Direction,
  type MapId,
} from "@tecmon/world-engine/map";
import type { MovementState } from "./motion.js";
import {
  parseAppearance,
  type Appearance,
} from "@tecmon/world-engine/appearance";

export const worldProtocol = 1;
export const worldChannel = "world";
export const worldStep = 0.05;
export const roomCapacity = 25;
export const reconnectSeconds = 120;
export const aoiEnter = 384;
export const aoiLeave = 448;

export type Guest = { name: string; appearance: Appearance };
export type WorldInput = {
  v: 1;
  type: "move";
  map: MapId;
  seq: number;
  direction: Direction | null;
  run: boolean;
};
export type WorldCommand =
  | WorldInput
  | { v: 1; type: "chat"; text: string }
  | { v: 1; type: "ping"; id: number }
  | { v: 1; type: "compact" }
  | { v: 1; type: "sync" };
export type PublicPlayer = MovementState & Guest & { id: string };
export type RemoteMotion = MovementState & { id: string };
export type LocalPlayer = PublicPlayer & { ack: number; canRun: boolean };
export type WorldState = {
  v: 1;
  type: "state";
  map: MapId;
  version: number;
  rev: number;
  full: boolean;
  self: LocalPlayer;
  up: PublicPlayer[];
  motion?: RemoteMotion[];
  left: string[];
  connected: number;
  minute: number;
};
export type ChatEvent = {
  v: 1;
  type: "chat";
  id: string;
  player: string;
  name: string;
  map: MapId;
  at: number;
  text: string;
};
export type WorldFailure =
  | "INVALID"
  | "VERSION"
  | "NAME_TAKEN"
  | "FULL"
  | "RATE"
  | "COOLDOWN"
  | "TRANSFER"
  | "AUTH"
  | "CHARACTER_BUSY"
  | "NOT_FOUND"
  | "UNAVAILABLE";
export type SaveStatus = "pending" | "saving" | "saved" | "failed";
export type WorldEvent =
  | WorldState
  | ChatEvent
  | { v: 1; type: "error"; code: WorldFailure }
  | { v: 1; type: "pong"; id: number }
  | { v: 1; type: "save"; phase: SaveStatus; savedAt: number }
  | { v: 1; type: "transfer"; map: MapId; seat: unknown };
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
function keys(value: Record<string, unknown>, allowed: string[]) {
  return (
    Object.keys(value).length === allowed.length &&
    allowed.every((key) => Object.hasOwn(value, key))
  );
}
const nonprinting = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
export function parseGuest(raw: unknown): Guest | WorldFailure {
  const v = record(raw);
  if (!v) return "INVALID";
  if (v.v !== worldProtocol) return "VERSION";
  if (
    !keys(v, ["v", "name", "appearance"]) ||
    typeof v.name !== "string" ||
    v.name.length > 80 ||
    nonprinting.test(v.name)
  )
    return "INVALID";
  const name = v.name.normalize("NFKC").trim().replace(/ +/g, " ");
  if (
    [...name].length < 3 ||
    [...name].length > 20 ||
    !/^[\p{L}\p{N}][\p{L}\p{N}\p{M} _-]*$/u.test(name) ||
    /^(admin(?:istrador)?|moderador|moderator|staff|sistema|tecm[oó]n)(?:$|[ _-])/iu.test(
      name,
    )
  )
    return "INVALID";
  const appearance = parseAppearance(v.appearance);
  return appearance ? { name, appearance } : "INVALID";
}

export function parseWorldCommand(raw: unknown): WorldCommand | WorldFailure {
  const v = record(raw);
  if (!v) return "INVALID";
  if (v.v !== worldProtocol) return "VERSION";
  if (
    v.type === "move" &&
    keys(v, ["v", "type", "map", "seq", "direction", "run"]) &&
    isMapId(v.map) &&
    typeof v.seq === "number" &&
    Number.isSafeInteger(v.seq) &&
    v.seq > 0 &&
    (v.direction === null || directions.some((dir) => dir === v.direction)) &&
    typeof v.run === "boolean"
  )
    return {
      v: 1,
      type: "move",
      map: v.map,
      seq: v.seq,
      direction: v.direction as Direction | null,
      run: v.run,
    };
  if (v.type === "sync" && keys(v, ["v", "type"]))
    return { v: 1, type: "sync" };
  if (v.type === "compact" && keys(v, ["v", "type"]))
    return { v: 1, type: "compact" };
  if (
    v.type === "ping" &&
    keys(v, ["v", "type", "id"]) &&
    typeof v.id === "number" &&
    Number.isSafeInteger(v.id) &&
    v.id >= 0
  )
    return { v: 1, type: "ping", id: v.id };
  if (
    v.type === "chat" &&
    keys(v, ["v", "type", "text"]) &&
    typeof v.text === "string" &&
    v.text.length <= 512 &&
    !nonprinting.test(v.text)
  ) {
    const text = v.text.normalize("NFC").trim();
    if (
      text &&
      [...text].length <= 160 &&
      new TextEncoder().encode(text).length <= 512
    )
      return { v: 1, type: "chat", text };
  }
  return "INVALID";
}
