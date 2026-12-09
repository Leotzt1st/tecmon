import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const folder = resolve(process.argv[2] ?? ".local/d02-final/private-heap");
const dest = resolve(process.argv[3] ?? "docs/d02-final/evidence/heap");
await mkdir(dest, { recursive: true });
const selected = [
  "WorldScene",
  "BootScene",
  "PreloadScene",
  "Game",
  "Tilemap",
  "TilemapLayer",
  "TilemapGPULayer",
  "WebGLRenderingContext",
  "CanvasRenderingContext2D",
  "HTMLCanvasElement",
  "Texture",
  "TimerEvent",
  "Image",
  "Sprite",
  "MovementKeys",
  "AbortController",
  "Promise",
  "FiberNode",
  "EventListener",
  "NativeContext",
  "Array",
  "Object",
];
const edgeAllow = new Set([
  "tecmonD02Harness",
  "sample",
  "advance",
  "pose",
  "art",
  "reason",
  "resolve",
  "reject",
  "run",
  "fn",
  "aborted",
  "onabort",
  "effect",
  "window",
  "document",
  "parent",
  "next",
  "previous",
  "children",
  "stateNode",
  "memoizedState",
  "memoizedProps",
  "updateQueue",
  "listener",
  "callback",
  "_events",
  "_eventsCount",
  "refs",
  "game",
  "texture",
  "textures",
  "canvas",
  "mapCache",
  "display",
  "layers",
  "position",
  "scene",
  "context",
  "native_context",
  "global_proxy",
  "prototype",
  "handler",
  "host",
  "nextEffect",
  "alternate",
  "options",
  "session",
  "signal",
  "value",
  "this",
]);
function analyse(raw) {
  const { snapshot, nodes, edges, strings } = JSON.parse(raw);
  const nf = snapshot.meta.node_fields,
    ef = snapshot.meta.edge_fields;
  const nt = snapshot.meta.node_types[nf.indexOf("type")],
    et = snapshot.meta.edge_types[ef.indexOf("type")];
  const shift = nf.length,
    stride = ef.length,
    length = nodes.length / shift;
  const type = nf.indexOf("type"),
    name = nf.indexOf("name"),
    size = nf.indexOf("self_size"),
    count = nf.indexOf("edge_count"),
    detached = nf.indexOf("detachedness");
  const kind = ef.indexOf("type"),
    to = ef.indexOf("to_node"),
    en = ef.indexOf("name_or_index"),
    weak = et.indexOf("weak");
  const row = new Int32Array(length + 1);
  const pStart = new Int32Array(length + 1);
  for (let i = 0; i < length; i++) {
    row[i + 1] = row[i] + nodes[i * shift + count] * stride;
    for (let t = row[i]; t < row[i + 1]; t += stride)
      if (edges[t + kind] !== weak) pStart[edges[t + to] / shift + 1]++;
  }
  for (let i = 0; i < length; i++) pStart[i + 1] += pStart[i];
  const cursor = pStart.slice(),
    pred = new Int32Array(pStart[length]);
  for (let i = 0; i < length; i++)
    for (let t = row[i]; t < row[i + 1]; t += stride) {
      if (edges[t + kind] === weak) continue;
      const j = edges[t + to] / shift;
      pred[cursor[j]++] = i;
    }
  const dfs = [0],
    seen = new Uint8Array(length),
    back = [],
    outgoing = row.slice();
  seen[0] = 1;
  while (dfs.length) {
    const last = dfs.at(-1);
    if (outgoing[last] === row[last + 1]) {
      back.push(dfs.pop());
      continue;
    }
    const t = outgoing[last];
    outgoing[last] += stride;
    if (edges[t + kind] === weak) continue;
    const j = edges[t + to] / shift;
    if (!seen[j]) {
      seen[j] = 1;
      dfs.push(j);
    }
  }
  const rpo = back.reverse(),
    rank = new Int32Array(length).fill(-1),
    dom = new Int32Array(length).fill(-1);
  rpo.forEach((n, i) => (rank[n] = i));
  const pathParent = new Int32Array(length).fill(-1);
  const pathEdge = new Int32Array(length).fill(-1);
  const queue = new Int32Array(length);
  pathParent[0] = 0;
  for (let head = 0, tail = 1; head < tail; head++) {
    const i = queue[head];
    for (let edge = row[i]; edge < row[i + 1]; edge += stride) {
      if (edges[edge + kind] === weak) continue;
      const j = edges[edge + to] / shift;
      if (pathParent[j] !== -1) continue;
      pathParent[j] = i;
      pathEdge[j] = edge;
      queue[tail++] = j;
    }
  }
  dom[0] = 0;
  function common(a, b) {
    while (a !== b) {
      while (rank[a] > rank[b]) a = dom[a];
      while (rank[b] > rank[a]) b = dom[b];
    }
    return a;
  }
  let changed = true,
    iterations = 0;
  while (changed) {
    iterations++;
    changed = false;
    for (const j of rpo.slice(1)) {
      let candidate = -1;
      for (let i = pStart[j]; i < pStart[j + 1]; i++) {
        const p = pred[i];
        if (dom[p] === -1) continue;
        candidate = candidate === -1 ? p : common(candidate, p);
      }
      if (dom[j] !== candidate) {
        dom[j] = candidate;
        changed = true;
      }
    }
  }
  const retained = Float64Array.from(
    { length },
    (_, i) => nodes[i * shift + size],
  );
  for (let i = rpo.length - 1; i > 0; i--) {
    const j = rpo[i];
    retained[dom[j]] += retained[j];
  }
  const constructor = (i) => strings[nodes[i * shift + name]];
  const category = (i) => nt[nodes[i * shift + type]];
  const safeName = (i) => {
    const label = constructor(i);
    const tag = category(i);
    return selected.includes(label) ||
      [
        "(GC roots)",
        "system / Context",
        "(Document DOM trees)",
        "Window",
        "Document",
      ].includes(label)
      ? label
      : tag;
  };
  const classes = {},
    seenClass = {},
    types = {};
  let detachedNodes = 0;
  for (let i = 0; i < length; i++) {
    const label = constructor(i),
      t = category(i),
      bytes = nodes[i * shift + size];
    const byType = (types[t] ??= { count: 0, shallowBytes: 0 });
    byType.count++;
    byType.shallowBytes += bytes;
    if (detached >= 0 && nodes[i * shift + detached] === 2) detachedNodes++;
    if (
      !selected.includes(label) ||
      !["object", "native", "hidden"].includes(t)
    )
      continue;
    const value = (classes[label] ??= {
      count: 0,
      shallowBytes: 0,
      maxRetainedBytes: 0,
      markedDetached: 0,
    });
    value.count++;
    value.shallowBytes += bytes;
    if (detached >= 0 && nodes[i * shift + detached] === 2)
      value.markedDetached++;
    if (seen[i] && retained[i] > value.maxRetainedBytes) {
      value.maxRetainedBytes = retained[i];
      seenClass[label] = i;
    }
  }
  function ancestry(i, parents) {
    const path = [];
    for (let depth = 0; i > 0 && depth < 16; depth++) {
      const edge = pathEdge[i];
      const type = et[edges[edge + kind]];
      const candidate = ["element", "hidden"].includes(type)
        ? type
        : strings[edges[edge + en]];
      path.push({
        class: safeName(i),
        edge: edgeAllow.has(candidate) ? candidate : type,
      });
      i = parents[i];
    }
    return path;
  }
  for (const className of [
    "WorldScene",
    "Game",
    "Tilemap",
    "HTMLCanvasElement",
    "Texture",
    "TimerEvent",
    "EventListener",
    "FiberNode",
    "AbortController",
  ]) {
    if (classes[className] && seenClass[className] !== undefined) {
      const i = seenClass[className];
      classes[className].strongPath = ancestry(i, pathParent);
      classes[className].dominatorChain = ancestry(i, dom).map((x) => x.class);
    }
  }
  const top = rpo
    .filter((i) => i > 0 && category(i) !== "synthetic")
    .sort((a, b) => retained[b] - retained[a])
    .slice(0, 10)
    .map((i) => ({
      class: safeName(i),
      type: category(i),
      shallowBytes: nodes[i * shift + size],
      retainedBytes: retained[i],
      dominator: safeName(dom[i]),
    }));
  return {
    nodes: length,
    reachable: rpo.length,
    edges: edges.length / stride,
    detachedNodes,
    iterations,
    types,
    classes,
    top,
  };
}
for (const name of (await readdir(folder)).filter((n) =>
  n.endsWith(".heapsnapshot"),
)) {
  const raw = await readFile(resolve(folder, name));
  const result = {
    source: name,
    bytes: raw.length,
    sha256: createHash("sha256").update(raw).digest("hex"),
    ...analyse(raw),
  };
  await writeFile(
    resolve(dest, name.replace(".heapsnapshot", ".json")),
    JSON.stringify(result, null, 2),
  );
  console.log(
    name,
    result.nodes,
    result.detachedNodes,
    result.classes.WorldScene?.count ?? 0,
    result.classes.HTMLCanvasElement?.count ?? 0,
  );
}
