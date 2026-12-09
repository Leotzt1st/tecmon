import { expect, test } from "vitest";
import {
  parseGuest,
  parseWorldCommand,
} from "../../packages/world-engine/src/realtime.js";
import { defaultAppearance } from "../../packages/world-engine/src/appearance.js";

test("normaliza convidado sem aceitar uma identidade enviada pelo cliente", () => {
  expect(
    parseGuest({ v: 1, name: "  Élio  Verde ", appearance: defaultAppearance }),
  ).toEqual({ name: "Élio Verde", appearance: defaultAppearance });
  expect(
    parseGuest({ v: 1, name: "Admin", appearance: defaultAppearance }),
  ).toBe("INVALID");
  expect(
    parseGuest({
      v: 1,
      name: "Pessoa",
      appearance: defaultAppearance,
      id: "1",
    }),
  ).toBe("INVALID");
  expect(
    parseGuest({
      v: 1,
      name: "Pessoa",
      appearance: { ...defaultAppearance, hair: 99 },
    }),
  ).toBe("INVALID");
  expect(
    parseGuest({ v: 2, name: "Pessoa", appearance: defaultAppearance }),
  ).toBe("VERSION");
});

test("não aceita posição, permissão, diagonal, identidade nem sequência arbitrária no input", () => {
  const base = {
    v: 1,
    type: "move",
    map: "eldoria-starter-town",
    seq: 1,
    direction: "west",
    run: true,
  };
  expect(parseWorldCommand(base)).toEqual(base);
  for (const extra of [
    { x: 16 },
    { canRun: true },
    { id: "outro" },
    { direction: "northeast" },
    { seq: Infinity },
    { seq: -1 },
    { map: "missing" },
  ])
    expect(parseWorldCommand({ ...base, ...extra })).toBe("INVALID");
});

test("chat normaliza texto e aplica limites de caracteres e UTF-8", () => {
  expect(
    parseWorldCommand({ v: 1, type: "chat", text: "  cafe\u0301  " }),
  ).toEqual({ v: 1, type: "chat", text: "café" });
  for (const text of [
    "",
    "   ",
    "inválido\nlinha",
    "a".repeat(161),
    "😀".repeat(129),
    "oculto\u200b",
  ])
    expect(parseWorldCommand({ v: 1, type: "chat", text })).toBe("INVALID");
});
