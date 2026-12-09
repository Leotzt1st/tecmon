import type { Direction } from "@tecmon/world-engine/map";
import type { GraphicsProfile } from "../graphics-profile.js";
import {
  initialMinute,
  type MovementPermissions,
} from "@tecmon/world-engine/motion";

export type WorldHud = {
  name: string;
  mapId: string;
  version: number;
  phase: string;
  time: string;
  busy: boolean;
  renderer: string;
  canRun: boolean;
  notice?: string;
};
export type WorldSession = {
  minute: number;
  permissions: MovementPermissions;
};
export const createSession = (): WorldSession => ({
  minute: initialMinute,
  permissions: { canRun: false },
});

export type WorldControls = {
  clearInput: () => void;
  setProfile: (profile: GraphicsProfile) => void;
  press: (id: string, direction: Direction) => void;
  run: (id: string) => void;
  release: (id: string) => void;
  pause: (next: boolean) => void;
  interact: () => void;
  dismiss: () => void;
};
