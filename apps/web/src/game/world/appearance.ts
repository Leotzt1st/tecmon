import { directions, type Direction } from "@tecmon/world-engine/map";

export const appearanceFields = [
  {
    key: "base",
    label: "Aparência base",
    options: ["Compacta", "Equilibrada", "Alta"],
  },
  {
    key: "skin",
    label: "Tom de pele",
    options: ["Sépia", "Bronze", "Oliva", "Pêssego", "Âmbar claro"],
  },
  {
    key: "hair",
    label: "Estilo de cabelo",
    options: ["Curto", "Franja", "Cacheado", "Preso"],
  },
  {
    key: "hairColor",
    label: "Cor do cabelo",
    options: ["Castanho", "Cobre", "Ônix", "Trigo", "Ameixa", "Prata"],
  },
  {
    key: "outfit",
    label: "Roupa",
    options: ["Colete", "Jaqueta", "Capa curta", "Macacão"],
  },
  {
    key: "outfitColor",
    label: "Cor da roupa",
    options: ["Esmeralda", "Marinho", "Vinho", "Ocre", "Lilás"],
  },
] as const;
export type AppearanceKey = (typeof appearanceFields)[number]["key"];
export type Appearance = Record<AppearanceKey, number>;
export const defaultAppearance: Appearance = Object.freeze({
  base: 1,
  skin: 3,
  hair: 0,
  hairColor: 0,
  outfit: 0,
  outfitColor: 0,
});

export function validatedAppearance(value: unknown): Appearance {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { ...defaultAppearance };
  const input = value as Record<string, unknown>;
  if (
    appearanceFields.some(
      ({ key, options }) =>
        typeof input[key] !== "number" ||
        !Number.isInteger(input[key]) ||
        Number(input[key]) < 0 ||
        Number(input[key]) >= options.length,
    )
  )
    return { ...defaultAppearance };
  return {
    base: Number(input.base),
    skin: Number(input.skin),
    hair: Number(input.hair),
    hairColor: Number(input.hairColor),
    outfit: Number(input.outfit),
    outfitColor: Number(input.outfitColor),
  };
}

const skins = ["#835147", "#a66c4e", "#b38755", "#e3a77d", "#f2c49c"];
const hairColors = [
  "#654431",
  "#a05437",
  "#27303d",
  "#d3a766",
  "#78546d",
  "#bac4c0",
];
const outfits = ["#448573", "#477ca2", "#b45559", "#b98e4d", "#866eb3"];
const trim = ["#a8d1ad", "#9cc7d8", "#e7a9a2", "#ecd797", "#c7b5e5"];

export function paintTrainer(
  ctx: CanvasRenderingContext2D,
  a: Appearance,
  direction: Direction,
  frame = 0,
) {
  const frameStep = frame === 0 ? 0 : (frame - 1) % 4;
  const gait = frame > 4 ? 2 : frame > 0 ? 1 : 0;
  const stride = frameStep === 0 ? gait : frameStep === 2 ? -gait : 0;
  const side = direction === "west" || direction === "east";
  const north = direction === "north";
  const right = direction === "east";
  const size = [1, 0, -1][a.base];
  const rise = a.base === 2 ? 1 : 0;
  const bob = gait && frameStep % 2 === 1 ? 1 : 0;
  const y = rise + bob;
  const skin = skins[a.skin],
    hair = hairColors[a.hairColor],
    outfit = outfits[a.outfitColor],
    highlight = trim[a.outfitColor];
  const dark = "#212e3a";
  const fill = (
    color: string,
    x: number,
    top: number,
    w: number,
    h: number,
  ) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, top, w, h);
  };
  fill("#283e43", 9, 29, 14, 2);
  fill(dark, 11, 23, 4, 6 - Math.max(0, -stride));
  fill(dark, 17, 23, 4, 6 - Math.max(0, stride));
  fill("#4f5662", 10, 27 - Math.max(0, -stride), 5, 3);
  fill("#4f5662", 17, 27 - Math.max(0, stride), 5, 3);
  fill(dark, 10 + size, 15 + y, 12 - size * 2, 10 - y);
  fill(outfit, 11 + size, 16 + y, 10 - size * 2, 8 - y);
  if (a.outfit === 0) fill(highlight, 15, 17 + y, 2, 6 - y);
  if (a.outfit === 1) {
    fill(highlight, 11 + size, 17 + y, 10 - size * 2, 2);
    fill("#345365", 12 + size, 21, 2, 2);
  }
  if (a.outfit === 2) {
    fill(outfit, 8, 17 + y, 16, 4);
    fill(highlight, 10, 17 + y, 12, 2);
  }
  if (a.outfit === 3) {
    fill(highlight, 12, 17 + y, 8, 2);
    fill(outfit, 13, 21, 6, 4);
  }
  if (north) {
    fill("#78574d", 13, 17 + y, 6, 6 - y);
    fill("#a77b5c", 14, 18 + y, 4, 3);
  }
  fill(skin, 8 + size, 19 + y + Math.max(0, stride), 2, 4);
  fill(skin, 22 - size, 19 + y + Math.max(0, -stride), 2, 4);
  fill(dark, 10, 6 + y, 12, 11);
  fill(skin, 11, 7 + y, 10, 9);
  fill(hair, 11, 6 + y, 10, north ? 8 : 4);
  const face = right ? 19 : 12;
  if (!north) {
    fill(dark, side ? face : 13, 11 + y, 1, 2);
    if (!side) fill(dark, 18, 11 + y, 1, 2);
  }
  if (a.hair === 0) fill(hair, 11, 7 + y, 2, north ? 8 : 5);
  if (a.hair === 1) {
    fill(hair, 12, 8 + y, 7, 3);
    fill(hair, 19, 8 + y, 2, 5);
  }
  if (a.hair === 2) {
    fill(hair, 10, 5 + y, 12, 5);
    fill(hair, 9, 7 + y, 3, 6);
    fill(hair, 20, 7 + y, 3, 6);
  }
  if (a.hair === 3) {
    fill(hair, 14, 4 + y, 5, 4);
    fill(hair, side && right ? 9 : 19, 10 + y, 4, 7);
  }
  fill("#f1d6a8", 12, 6 + y, 3, 1);
}
export function trainerSheet(appearance: Appearance) {
  const sheet = document.createElement("canvas");
  sheet.width = 9 * 32;
  sheet.height = directions.length * 32;
  const ctx = sheet.getContext("2d");
  if (!ctx) throw new Error("Prévia do treinador indisponível");
  directions.forEach((direction, row) => {
    for (let frame = 0; frame < 9; frame++) {
      ctx.save();
      ctx.translate(frame * 32, row * 32);
      paintTrainer(ctx, appearance, direction, frame);
      ctx.restore();
    }
  });
  return sheet;
}
