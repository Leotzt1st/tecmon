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

export function parseAppearance(value: unknown): Appearance | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).length !== appearanceFields.length ||
    appearanceFields.some(
      ({ key, options }) =>
        typeof input[key] !== "number" ||
        !Number.isInteger(input[key]) ||
        Number(input[key]) < 0 ||
        Number(input[key]) >= options.length,
    )
  )
    return undefined;
  return {
    base: Number(input.base),
    skin: Number(input.skin),
    hair: Number(input.hair),
    hairColor: Number(input.hairColor),
    outfit: Number(input.outfit),
    outfitColor: Number(input.outfitColor),
  };
}

export function validatedAppearance(value: unknown): Appearance {
  return parseAppearance(value) ?? { ...defaultAppearance };
}
