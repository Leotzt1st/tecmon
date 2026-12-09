export type Renderer = "WebGL" | "Canvas";
export type RendererPreference = "auto" | "canvas";
export type EngineState =
  | { phase: "loading"; progress?: number }
  | { phase: "ready"; renderer: Renderer; fallback: boolean }
  | { phase: "error"; reason: "context" | "initialization" | "asset" };
export type GameOptions = {
  host: HTMLElement;
  preference: RendererPreference;
  reducedMotion: boolean;
  signal: AbortSignal;
  update: (state: EngineState) => void;
  world?: {
    appearance: Appearance;
    network?: WorldConnection;
    profile: GraphicsProfile;
    session: WorldSession;
    observe: (state: WorldHud) => void;
    controls: (controls: WorldControls) => void;
    menu: () => void;
  };
};
import type { Appearance } from "./world/appearance.js";
import type { GraphicsProfile } from "./graphics-profile.js";
import type { WorldConnection } from "./world/network.js";
import type { WorldControls, WorldHud, WorldSession } from "./world/session.js";
