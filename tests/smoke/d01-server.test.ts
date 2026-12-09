import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { Client } from "@colyseus/sdk";
import { expect, test } from "vitest";
import { createApp } from "../../apps/server/src/app.js";
import { startServer } from "../../apps/server/src/runtime.js";
import { envelope, technicalRoom } from "../../packages/protocol/src/index.js";

test("factory isolada, liveness positiva e readiness indisponível", async () => {
  const app = createApp(() => false);
  try {
    expect(app.server.listening).toBe(false);
    expect((await app.inject("/health/live")).json()).toMatchObject({
      type: "health.live",
      payload: { ok: true },
    });
    expect((await app.inject("/health/ready")).statusCode).toBe(503);
  } finally {
    await app.close();
  }
});

test("relata porta HTTP ocupada preservando seu processo", async () => {
  const occupied = createServer();
  try {
    await new Promise<void>((resolve) =>
      occupied.listen(0, "127.0.0.1", resolve),
    );
    const port = (occupied.address() as AddressInfo).port;
    await expect(
      startServer({ httpPort: port, realtimePort: 0 }),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
    expect(occupied.listening).toBe(true);
  } finally {
    occupied.close();
  }
});

test("HTTP e Colyseus em loopback, contratos versionados e encerramento", async () => {
  const runtime = await startServer({ httpPort: 0, realtimePort: 0 });
  try {
    expect(new URL(runtime.http).hostname).toBe("127.0.0.1");
    expect(new URL(runtime.realtime).hostname).toBe("127.0.0.1");
    expect((await fetch(runtime.http + "/health/ready")).status).toBe(200);
    const status = await fetch(
      runtime.http + "/api/v1/status?version=1&requestId=abc",
    );
    expect(status.headers.get("access-control-allow-origin")).toBeNull();
    expect(await status.json()).toEqual(
      envelope("status.response", "abc", {
        project: "TECMON",
        projectVersion: "0.1.0-d01",
        available: true,
      }),
    );
    expect(
      (await fetch(runtime.http + "/api/v1/status?version=9&requestId=abc"))
        .status,
    ).toBe(409);
    expect(
      (await fetch(runtime.http + "/api/v1/status?version=1&requestId=%20"))
        .status,
    ).toBe(400);
    expect((await fetch(runtime.http + "/missing")).status).toBe(404);
    expect((await fetch(runtime.http + "/" + "x".repeat(520))).status).toBe(
      414,
    );

    const room = await new Client(runtime.realtime).joinOrCreate(technicalRoom);
    try {
      const responses: unknown[] = [];
      room.onMessage("technical", (response: unknown) =>
        responses.push(response),
      );
      room.send(
        "technical",
        envelope("technical.ping", "abc", { nonce: "test1" }),
      );
      room.send("technical", {
        ...envelope("technical.ping", "def", { nonce: "test1" }),
        version: 99,
      });
      room.send("technical", envelope("technical.ping", "ghi", { nonce: 44 }));
      room.send("other", {});
      await expect
        .poll(() => responses)
        .toEqual([
          envelope("technical.pong", "abc", { nonce: "test1" }),
          envelope("protocol.error", "def", { code: "VERSION_MISMATCH" }),
          envelope("protocol.error", "ghi", { code: "INVALID_MESSAGE" }),
          envelope("protocol.error", "invalid", { code: "UNKNOWN_TYPE" }),
        ]);
    } finally {
      await room.leave();
    }
  } finally {
    await runtime.close();
  }
  expect(runtime.app.server.listening).toBe(false);
  await expect(fetch(runtime.realtime)).rejects.toThrow();
}, 10000);
