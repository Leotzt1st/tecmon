import type { AddressInfo } from "node:net";
import { Client } from "@colyseus/sdk";
import { expect, test } from "vitest";
import {
  createHttpProbe,
  createWebSocketProbe,
} from "../../apps/server/src/diagnostic.js";

test("Fastify responde via loopback, trata rota ausente e libera a porta", async () => {
  const app = createHttpProbe();
  let url: string;
  try {
    url = await app.listen({ host: "127.0.0.1", port: 0 });
    expect((app.server.address() as AddressInfo).address).toBe("127.0.0.1");
    const response = await fetch(`${url}/d00/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ diagnostic: "D00", ok: true });
    expect((await fetch(`${url}/missing`)).status).toBe(404);
  } finally {
    await app.close();
  }
  expect(app.server.listening).toBe(false);
});

test("Colyseus troca mensagens sintéticas, rejeita formato inválido e libera a porta", async () => {
  const { server, transport } = createWebSocketProbe();
  try {
    await server.listen(0, "127.0.0.1");
    const address = transport.server?.address() as AddressInfo;
    expect(address.address).toBe("127.0.0.1");
    const client = new Client(`http://127.0.0.1:${address.port}`);
    const room = await client.joinOrCreate("d00_probe");
    try {
      const invalid = new Promise((resolve) =>
        room.onMessage("invalid", resolve),
      );
      room.send("probe", { nonce: 42 });
      await expect(invalid).resolves.toEqual({ code: "INVALID_PROBE" });

      const echo = new Promise((resolve) => room.onMessage("echo", resolve));
      room.send("probe", { nonce: "d00" });
      await expect(echo).resolves.toEqual({ nonce: "d00" });
    } finally {
      await room.leave();
    }
  } finally {
    await server.gracefullyShutdown(false);
  }
  expect(transport.server?.listening).toBe(false);
}, 10_000);
