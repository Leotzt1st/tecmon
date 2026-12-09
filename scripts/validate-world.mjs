import { readFile, readdir } from "node:fs/promises";
import {
  validateMap,
  validateGraph,
  mapIds,
} from "../packages/world-engine/src/map.ts";

const directory = new URL("../game-data/maps/", import.meta.url);
const names = (await readdir(directory))
  .filter((name) => name.endsWith(".json"))
  .sort();
if (
  names.join(",") !==
  mapIds
    .map((id) => id + ".json")
    .sort()
    .join(",")
)
  throw new Error("Conjunto de seis arquivos Tiled divergente");
const png = await readFile(
  new URL("../apps/web/public/art/world-atlas.png", import.meta.url),
);
if (
  png.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
  png.readUInt32BE(16) !== 144 ||
  png.readUInt32BE(20) !== 72
)
  throw new Error("Atlas PNG ausente ou incompatível");
const provenance = await readFile(
  new URL("../assets/PROVENANCE.md", import.meta.url),
  "utf8",
);
if (!provenance.includes("world-atlas.png"))
  throw new Error("Atlas sem registro de procedência");
const maps = await Promise.all(
  mapIds.map(async (id) => {
    const text = await readFile(new URL(id + ".json", directory), "utf8");
    if (Buffer.byteLength(text) > 350000)
      throw new Error(id + ": documento muito grande");
    return validateMap(JSON.parse(text), id);
  }),
);
validateGraph(maps);
console.log(
  JSON.stringify(
    maps.map(
      ({
        id,
        version,
        label,
        columns,
        rows,
        portals,
        spawns,
        lights,
        effects,
      }) => ({
        id,
        version,
        label,
        columns,
        rows,
        portals,
        spawns,
        lights: lights.length,
        effects: effects.length,
      }),
    ),
    null,
    2,
  ),
);
