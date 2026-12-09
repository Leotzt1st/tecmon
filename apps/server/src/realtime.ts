import { Room, Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import {
  envelope,
  parsePing,
  protocolError,
  technicalRoom,
} from "@tecmon/protocol";

class TechnicalRoom extends Room {
  maxClients = 1;
  onCreate() {
    this.onMessage("technical", (client, value: unknown) => {
      const message = parsePing(value);
      client.send(
        "technical",
        message.type === "protocol.error"
          ? message
          : envelope("technical.pong", message.requestId, message.payload),
      );
    });
    this.onMessage("*", (client) => {
      client.send("technical", protocolError("invalid", "UNKNOWN_TYPE"));
    });
  }
}

export function createRealtime() {
  const transport = new WebSocketTransport({
    maxPayload: 2048,
    perMessageDeflate: false,
    beforeUpgrade: (request) =>
      request.headers.has("origin")
        ? new Response(null, { status: 403 })
        : undefined,
  });
  const server = new Server({
    transport,
    greet: false,
    gracefullyShutdown: false,
    auth: false,
  });
  server.define(technicalRoom, TechnicalRoom);
  return { server, transport };
}
