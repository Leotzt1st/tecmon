export const mapIds = [
  "eldoria-starter-town",
  "eldoria-route-01",
  "eldoria-route-02",
  "starter-home",
  "recovery-center",
  "workshop",
] as const;
export type MapId = (typeof mapIds)[number];
export const startingMap: MapId = "eldoria-starter-town";
export const tileSize = 16;
export const mapVersion = 1;
export const atlasName = "tecmon-d02-v1";
export const atlasAsset = "/art/world-atlas.png";
export const directions = ["south", "west", "east", "north"] as const;
export type Direction = (typeof directions)[number];
export type WorldPosition = { x: number; y: number };
export type TilePosition = { column: number; row: number };
export type WorldBounds = { width: number; height: number };
export type SpawnPoint = WorldPosition & { id: string; facing: Direction };
export type PortalDefinition = WorldPosition & {
  id: string;
  width: number;
  height: number;
  target: MapId;
  spawn: string;
  transition: "fade";
  requires?: "canRun";
};
export type InteractionPoint = WorldPosition & { id: string; text: string };
export type EnvironmentProfile = "exterior" | "interior";
type Effect = WorldPosition & { effect: "water" | "leaf" | "night" };
export type MapDefinition = {
  id: MapId;
  version: number;
  label: string;
  profile: EnvironmentProfile;
  columns: number;
  rows: number;
  bounds: WorldBounds;
  collision: readonly number[];
  spawns: readonly SpawnPoint[];
  portals: readonly PortalDefinition[];
  objects: readonly (WorldPosition & { tile: number })[];
  interactions: readonly InteractionPoint[];
  lights: readonly (WorldPosition & { radius: number })[];
  effects: readonly Effect[];
};
const grids = [
  "Ground",
  "GroundDetails",
  "DecorationBelow",
  "Collision",
  "Overhead",
] as const;
const groups = [
  "Objects",
  "Portals",
  "Spawns",
  "Interactions",
  "Lights",
  "AmbientEffects",
  "EncounterZones",
] as const;
type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : undefined;
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const integer = (value: unknown, low: number, high: number): value is number =>
  finite(value) && Number.isInteger(value) && value >= low && value <= high;
const slug = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(value);
export function isMapId(value: unknown): value is MapId {
  return typeof value === "string" && mapIds.some((id) => id === value);
}
function properties(
  value: unknown,
  allowed: string[],
  fail: (field: string) => never,
): RecordValue {
  if (!Array.isArray(value)) return fail("propriedades ausentes");
  const result: RecordValue = Object.create(null);
  for (const line of value) {
    const property = record(line);
    const name = property?.name;
    if (
      typeof name !== "string" ||
      !allowed.includes(name) ||
      Object.hasOwn(result, name)
    )
      return fail("propriedade inválida ou duplicada");
    if (property?.type !== "string" && property?.type !== "int")
      return fail("tipo de propriedade inválido");
    if (
      (property.type === "string" && typeof property.value !== "string") ||
      (property.type === "int" && !integer(property.value, 0, 4096))
    )
      return fail("valor de propriedade inválido");
    result[name] = property.value;
  }
  return result;
}
export function tileAt(p: WorldPosition): TilePosition {
  return {
    column: Math.floor(p.x / tileSize),
    row: Math.floor(p.y / tileSize),
  };
}
export function blocked(map: MapDefinition, x: number, y: number): boolean {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < 0 ||
    y < 0 ||
    x >= map.bounds.width ||
    y >= map.bounds.height
  )
    return true;
  return (
    map.collision[
      Math.floor(y / tileSize) * map.columns + Math.floor(x / tileSize)
    ] !== 0
  );
}
export function fits(map: MapDefinition, p: WorldPosition): boolean {
  return (
    !blocked(map, p.x - 4, p.y - 3) &&
    !blocked(map, p.x + 3, p.y - 3) &&
    !blocked(map, p.x - 4, p.y + 2) &&
    !blocked(map, p.x + 3, p.y + 2)
  );
}
export function onPortal(p: WorldPosition, portal: PortalDefinition): boolean {
  return (
    p.x >= portal.x &&
    p.y >= portal.y &&
    p.x < portal.x + portal.width &&
    p.y < portal.y + portal.height
  );
}

export function validateMap(value: unknown, expected: MapId): MapDefinition {
  const fail = (field: string): never => {
    throw new Error(`${expected}.json: ${field}`);
  };
  const source = record(value);
  if (
    !source ||
    source.type !== "map" ||
    source.orientation !== "orthogonal" ||
    source.infinite !== false ||
    source.tilewidth !== tileSize ||
    source.tileheight !== tileSize ||
    !integer(source.width, 8, 96) ||
    !integer(source.height, 8, 96)
  )
    return fail("formato ou dimensões inválidas");
  const { width: columns, height: rows } = source;
  const config = properties(
    source.properties,
    ["mapId", "mapVersion", "label", "profile"],
    fail,
  );
  if (
    config.mapId !== expected ||
    config.mapVersion !== mapVersion ||
    typeof config.label !== "string" ||
    config.label.length < 1 ||
    config.label.length > 80 ||
    (config.profile !== "exterior" && config.profile !== "interior")
  ) {
    return fail("ID, versão, nome ou perfil inválido");
  }
  const atlas =
    Array.isArray(source.tilesets) && source.tilesets.length === 1
      ? record(source.tilesets[0])
      : undefined;
  if (
    !atlas ||
    atlas.name !== atlasName ||
    atlas.firstgid !== 1 ||
    atlas.tilecount !== 32 ||
    atlas.columns !== 8 ||
    atlas.tilewidth !== 16 ||
    atlas.tileheight !== 16 ||
    atlas.margin !== 1 ||
    atlas.spacing !== 2 ||
    atlas.imagewidth !== 144 ||
    atlas.imageheight !== 72 ||
    atlas.image !== "../../apps/web/public/art/world-atlas.png"
  )
    return fail("atlas sem registro, dimensão ou caminho inválido");
  if (
    !Array.isArray(source.layers) ||
    source.layers.length !== grids.length + groups.length
  )
    return fail("camadas ausentes");
  const layers = new Map<string, RecordValue>();
  const layerIds = new Set<number>();
  for (const raw of source.layers) {
    const item = record(raw);
    if (
      !item ||
      typeof item.name !== "string" ||
      layers.has(item.name) ||
      !integer(item.id, 1, 99) ||
      layerIds.has(item.id) ||
      item.x !== 0 ||
      item.y !== 0 ||
      (item.offsetx !== undefined && item.offsetx !== 0) ||
      (item.offsety !== undefined && item.offsety !== 0)
    )
      return fail("camada duplicada, deslocada ou inválida");
    layers.set(item.name, item);
    layerIds.add(item.id);
  }
  for (const key of grids) {
    const l = layers.get(key);
    if (
      !l ||
      l.type !== "tilelayer" ||
      l.width !== columns ||
      l.height !== rows ||
      !Array.isArray(l.data) ||
      l.data.length !== rows * columns ||
      l.data.some((v) => !integer(v, key === "Ground" ? 1 : 0, 32))
    )
      return fail(key + ": grades ou gids inválidos");
  }
  const result: {
    -readonly [
      Key in keyof MapDefinition
    ]: MapDefinition[Key] extends readonly (infer Entry)[]
      ? Entry[]
      : MapDefinition[Key];
  } = {
    id: expected,
    version: mapVersion,
    label: config.label,
    profile: config.profile,
    columns,
    rows,
    bounds: { width: columns * tileSize, height: rows * tileSize },
    collision: layers.get("Collision")?.data as number[],
    spawns: [],
    portals: [],
    objects: [],
    interactions: [],
    lights: [],
    effects: [],
  };
  const objectIds = new Set<number>();
  for (const key of groups) {
    const layer = layers.get(key);
    if (
      !layer ||
      layer.type !== "objectgroup" ||
      !Array.isArray(layer.objects) ||
      layer.objects.length > 768 ||
      (key === "EncounterZones" && layer.objects.length !== 0)
    )
      return fail(key + ": objetos inválidos");
    const names = new Set<string>();
    for (const raw of layer.objects) {
      const obj = record(raw);
      if (
        !obj ||
        !integer(obj.id, 1, 1200) ||
        objectIds.has(obj.id) ||
        !slug(obj.name) ||
        names.has(obj.name) ||
        !finite(obj.x) ||
        !finite(obj.y) ||
        obj.x < 0 ||
        obj.y < 0 ||
        obj.x >= result.bounds.width ||
        obj.y >= result.bounds.height ||
        obj.type !== key ||
        obj.rotation !== 0
      )
        return fail(key + ": objeto inválido, duplicado ou fora do mapa");
      objectIds.add(obj.id);
      names.add(obj.name);
      const { x, y, name: id } = obj;
      const point = { x, y };
      const bad = (why: string) => fail(`${key}/${id}: ${why}`);
      if (
        key !== "Portals" &&
        (obj.width !== 0 || obj.height !== 0 || obj.point !== true)
      )
        return bad("ponto inválido");
      switch (key) {
        case "Spawns": {
          const p = properties(obj.properties, ["facing"], bad);
          const facing = directions.find((d) => d === p.facing);
          if (!facing || !fits(result, point))
            return bad("spawn bloqueado ou sem direção");
          result.spawns.push({ id, ...point, facing });
          break;
        }
        case "Portals": {
          const p = properties(
            obj.properties,
            ["target", "spawn", "transition", "requires"],
            bad,
          );
          if (
            !integer(obj.width, 1, 64) ||
            !integer(obj.height, 1, 64) ||
            x + obj.width > result.bounds.width ||
            y + obj.height > result.bounds.height ||
            !isMapId(p.target) ||
            p.target === expected ||
            !slug(p.spawn) ||
            p.transition !== "fade" ||
            (p.requires !== undefined && p.requires !== "canRun") ||
            !fits(result, { x: x + obj.width / 2, y: y + obj.height / 2 })
          )
            return bad("área, destino ou regra inválida");
          result.portals.push({
            id,
            x,
            y,
            width: obj.width,
            height: obj.height,
            target: p.target,
            spawn: p.spawn,
            transition: "fade",
            ...(p.requires === "canRun" ? { requires: p.requires } : {}),
          });
          break;
        }
        case "Objects": {
          const p = properties(obj.properties, ["tile"], bad);
          if (!integer(p.tile, 1, 32)) return bad("gid inválido");
          result.objects.push({ ...point, tile: p.tile });
          break;
        }
        case "Interactions": {
          const p = properties(obj.properties, ["text"], bad);
          if (
            typeof p.text !== "string" ||
            !p.text.trim() ||
            p.text.length > 240
          )
            return bad("texto inválido");
          result.interactions.push({ id, ...point, text: p.text });
          break;
        }
        case "Lights": {
          const p = properties(obj.properties, ["radius"], bad);
          if (!integer(p.radius, 8, 96)) return bad("raio inválido");
          result.lights.push({ ...point, radius: p.radius });
          break;
        }
        case "AmbientEffects": {
          const p = properties(obj.properties, ["effect"], bad);
          if (
            p.effect !== "water" &&
            p.effect !== "leaf" &&
            p.effect !== "night"
          )
            return bad("efeito inválido");
          result.effects.push({ ...point, effect: p.effect });
          break;
        }
      }
    }
  }
  if (
    !result.spawns.some(
      (s) => s.id === (expected === startingMap ? "start" : "entry"),
    ) ||
    !result.portals.length ||
    result.lights.length > 64 ||
    result.effects.length > 32 ||
    result.spawns.some((spawn) =>
      result.portals.some((portal) => onPortal(spawn, portal)),
    )
  )
    return fail("spawn inicial, portal ou orçamento inválido");
  return result;
}

export function validateGraph(maps: readonly MapDefinition[]) {
  const index = new Map(maps.map((map) => [map.id, map]));
  if (
    maps.length !== mapIds.length ||
    index.size !== mapIds.length ||
    mapIds.some((id) => !index.has(id))
  )
    throw new Error("Grafo: conjunto de mapas inválido ou duplicado");
  for (const map of maps) {
    const initial = map.spawns.find(
      (spawn) => spawn.id === (map.id === startingMap ? "start" : "entry"),
    );
    if (!initial) throw new Error(`${map.id}: ponto inicial ausente`);
    const at = tileAt(initial);
    const seen = new Set<string>();
    const queue = [[at.column, at.row]];
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const [column, row] = queue[cursor];
      const id = `${column},${row}`;
      if (seen.has(id) || blocked(map, column * 16 + 8, row * 16 + 8)) continue;
      seen.add(id);
      queue.push(
        [column - 1, row],
        [column + 1, row],
        [column, row - 1],
        [column, row + 1],
      );
    }
    for (const portal of map.portals) {
      const target = index.get(portal.target);
      const tile = tileAt({
        x: portal.x + portal.width / 2,
        y: portal.y + portal.height / 2,
      });
      if (
        !target?.spawns.some((spawn) => spawn.id === portal.spawn) ||
        !target.portals.some((back) => back.target === map.id) ||
        !seen.has(`${tile.column},${tile.row}`)
      )
        throw new Error(
          `${map.id}.json: Portals/${portal.id}: destino inacessível, sem spawn ou sem retorno`,
        );
    }
    if (
      map.spawns.some((spawn) => {
        const tile = tileAt(spawn);
        return !seen.has(`${tile.column},${tile.row}`);
      })
    ) {
      throw new Error(
        `${map.id}.json: checkpoint desconectado da área caminhável`,
      );
    }
  }
}
