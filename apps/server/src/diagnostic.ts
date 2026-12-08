import Fastify from "fastify";
import { Room, Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { isDiagnosticMessage } from "@tecmon/validation";

export function createHttpProbe() {
  const app = Fastify();
  app.get("/d00/health", async () => ({ diagnostic: "D00", ok: true }));
  return app;
}

class DiagnosticRoom extends Room {
  onCreate() {
    this.onMessage("probe", (client, payload: unknown) => {
      if (!isDiagnosticMessage(payload)) {
        client.send("invalid", { code: "INVALID_PROBE" });
        return;
      }
      client.send("echo", { nonce: payload.nonce });
    });
  }
}

export function createWebSocketProbe() {
  const transport = new WebSocketTransport();
  const server = new Server({
    transport,
    gracefullyShutdown: false,
    greet: false,
  });
  server.define("d00_probe", DiagnosticRoom);
  return { server, transport };
}
