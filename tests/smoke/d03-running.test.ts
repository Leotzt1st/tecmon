import { Client } from "@colyseus/sdk";
import { expect, test } from "vitest";
import { startServer } from "../../apps/server/src/runtime.js";
import { defaultAppearance } from "../../packages/world-engine/src/appearance.js";
import type { WorldState } from "../../packages/world-engine/src/realtime.js";

test("fixture autorizada somente no servidor preserva corrida durante portal e reconexão", async () => {
  const server = await startServer(
    { httpPort: 0, realtimePort: 0 },
    false,
    (name) => name === "Piloto Local",
  );
  const sdk = new Client(server.realtime);
  let room: Awaited<ReturnType<Client["consumeSeatReservation"]>> | undefined;
  let state: WorldState | undefined;
  let sequence = 0;
  let resumed = false;
  function bind(next: Awaited<ReturnType<Client["consumeSeatReservation"]>>) {
    room = next;
    sequence = 0;
    next.reconnection.minUptime = 0;
    next.onReconnect(() => {
      resumed = true;
    });
    next.onMessage("world", (value) => {
      if (value.type === "state") state = value as WorldState;
      if (value.type === "transfer")
        void sdk.consumeSeatReservation(value.seat).then(bind);
    });
  }
  try {
    const response = await fetch(server.http + "/api/v1/world/guest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        v: 1,
        name: "Piloto Local",
        appearance: defaultAppearance,
      }),
    });
    const entry = await response.json();
    bind(await sdk.consumeSeatReservation(entry.seat));
    await expect.poll(() => state?.self.canRun).toBe(true);
    const initial = state!.self.x;
    room!.send("world", {
      v: 1,
      type: "move",
      map: state!.map,
      seq: ++sequence,
      direction: "west",
      run: true,
    });
    await expect.poll(() => state!.self.x).toBeCloseTo(initial - 6.4, 4);
    for (let i = 0; i < 53 && state?.map === "eldoria-starter-town"; i++) {
      room!.send("world", {
        v: 1,
        type: "move",
        map: state!.map,
        seq: ++sequence,
        direction: "west",
        run: true,
      });
      await new Promise((done) => setTimeout(done, 55));
    }
    await expect.poll(() => state?.map).toBe("eldoria-route-01");
    expect(state!.self.canRun).toBe(true);
    void room!.leave(false);
    await expect.poll(() => resumed, { timeout: 7000 }).toBe(true);
    expect(state!.self.canRun).toBe(true);
  } finally {
    await room?.leave();
    await server.close();
  }
}, 15000);
