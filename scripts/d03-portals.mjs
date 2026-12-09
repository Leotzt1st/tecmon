import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { actor, isolatedServer, until } from "./d03-harness.mjs";

const out = resolve(".local/d03/evidence/load");
await mkdir(out, { recursive: true });
const server = await isolatedServer();
const observer = await actor(server, "Relógio Vila");
const results = [];
let active;
try {
  for (const [label, dest, direction, align, exit] of [
    ["Rota 01", "eldoria-route-01", "west", null, "west"],
    ["Rota 02", "eldoria-route-02", "east", null, "west"],
    ["Casa", "starter-home", "north", 456, "south"],
    ["Centro", "recovery-center", "north", 520, "south"],
    ["Oficina", "workshop", "north", 584, "south"],
  ]) {
    active = await actor(server, "Percurso " + label);
    try {
      if (align !== null) {
        for (
          let i = 0;
          i < 26 && Math.abs(active.state.self.x - align) > 5;
          i++
        ) {
          active.direction = active.state.self.x > align ? "west" : "east";
          active.control();
          await sleep(54);
        }
        assert.ok(Math.abs(active.state.self.x - align) <= 5);
      }
      const entered = async (map, move, limit = 4000) => {
        const start = performance.now();
        active.direction = move;
        while (active.state?.map !== map && performance.now() - start < limit) {
          active.control();
          await sleep(52);
        }
        active.direction = null;
        active.control();
        await until(() => active.state?.map === map, "travessia " + map, 1000);
        return performance.now() - start;
      };
      const outMs = await entered(dest, direction);
      assert.equal(active.state.connected, 1);
      await until(
        () => observer.state.connected === 1,
        "Isolamento após entrada",
      );
      assert.equal(active.state.self.canRun, false);
      const clock =
        Math.abs(active.state.minute - observer.state.minute) * 1000;
      assert.ok(clock < 150);
      const returnMs = await entered("eldoria-starter-town", exit, 2500);
      await until(
        () => observer.state.connected === 2,
        "Contagem após retorno",
      );
      results.push({
        label,
        dest,
        outMs,
        returnMs,
        clockDifferenceMsEquivalent: clock,
        pass: true,
      });
    } catch (error) {
      results.push({ label, dest, pass: false, error: error.message });
    } finally {
      await active.close();
      active = undefined;
    }
  }
} finally {
  await active?.close();
  await observer.close();
  await server.close();
  await writeFile(
    resolve(out, "portals.json"),
    JSON.stringify(results, null, 2),
  );
}
console.log(JSON.stringify(results));
if (results.some((x) => !x.pass)) process.exitCode = 1;
