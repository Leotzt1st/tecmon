import {
  isMapId,
  validateMap,
  type MapDefinition,
  type MapId,
} from "@tecmon/world-engine/map";

const files = import.meta.glob<unknown>(
  "../../../../../game-data/maps/*.json",
  { import: "default" },
);

export type WorldMapAsset = { definition: MapDefinition; raw: unknown };

export async function loadWorldMap(id: MapId): Promise<WorldMapAsset> {
  if (!isMapId(id)) throw new Error("Mapa não permitido");
  const loader = files[`../../../../../game-data/maps/${id}.json`];
  if (!loader) throw new Error("Mapa não empacotado: " + id);
  const raw = await loader();
  return { definition: validateMap(raw, id), raw };
}
