import { Room, Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import {
  envelope,
  parsePing,
  protocolError,
  technicalRoom,
} from "@tecmon/protocol";
import { createWorld } from "./world.js";
import type { CharacterStore } from "./database.js";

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

export function createRealtime(
  permitFixture?: (name: string) => boolean,
  clockFixture?: (elapsedSeconds: number) => number,
  accounts?: CharacterStore,
) {
  const world = createWorld(permitFixture, clockFixture, accounts);
  const origins = new Set<string>();
  function allowWebOrigin(address: string) {
    const url = new URL(address);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port)
      throw new Error("Origem do cliente deve ser loopback.");
    origins.add(url.origin);
  }
  const transport = new WebSocketTransport({
    maxPayload: 2048,
    perMessageDeflate: false,
    beforeUpgrade: (request) => {
      const origin = request.headers.get("origin");
      if (!origin) return;
      const room = new URL(request.url).pathname.split("/").at(-1);
      if (
        !origins.has(origin) ||
        ![...world.rooms.values()].some((item) => item.roomId === room)
      )
        return new Response(null, { status: 403 });
    },
  });
  const server = new Server({
    transport,
    greet: false,
    gracefullyShutdown: false,
    auth: false,
  });
  server.define(technicalRoom, TechnicalRoom);
  server.define(world.roomName, world.WorldRoom);
  return { server, transport, world, origins, allowWebOrigin };
}
