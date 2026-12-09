import type { Direction } from "@tecmon/world-engine/map";
import { MovementKeys } from "@tecmon/world-engine/motion";

const mapping: Readonly<Record<string, Direction>> = {
  ArrowUp: "north",
  KeyW: "north",
  ArrowDown: "south",
  KeyS: "south",
  ArrowLeft: "west",
  KeyA: "west",
  ArrowRight: "east",
  KeyD: "east",
};

export function bindWorldInput(
  keys: MovementKeys,
  signal: AbortSignal,
  interact: () => void,
  menu: () => void,
) {
  window.addEventListener(
    "keydown",
    (event) => {
      if (
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.defaultPrevented ||
        (event.target instanceof HTMLElement &&
          event.target.closest(
            "input,select,textarea,button,dialog,[contenteditable]",
          ) &&
          (event.key !== "Escape" || event.target.closest("dialog")))
      )
        return;
      const direction = mapping[event.code];
      if (direction) {
        event.preventDefault();
        if (!event.repeat) keys.press(event.code, direction);
      } else if (event.code.startsWith("Shift")) keys.run(event.code);
      else if (
        !event.repeat &&
        (event.code === "KeyE" || event.code === "Enter")
      ) {
        event.preventDefault();
        interact();
      } else if (!event.repeat && event.code === "Escape") {
        event.preventDefault();
        menu();
      }
    },
    { signal },
  );
  window.addEventListener("keyup", (event) => keys.release(event.code), {
    signal,
  });
  window.addEventListener("blur", () => keys.clear(), { signal });
  window.addEventListener("pagehide", () => keys.clear(), { signal });
  document.addEventListener("visibilitychange", () => keys.clear(), { signal });
  signal.addEventListener("abort", () => keys.clear(), { once: true });
}
