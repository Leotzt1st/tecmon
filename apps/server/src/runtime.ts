import type { AddressInfo } from "node:net";
import { createApp } from "./app.js";
import { loopback, serverConfig } from "./config.js";
import { createRealtime } from "./realtime.js";

export async function startServer(config = serverConfig(), logger = false) {
  let ready = false;
  let cleanup: Promise<void> | undefined;
  const app = createApp(() => ready, logger);
  const realtime = createRealtime();
  function close() {
    ready = false;
    return (cleanup ??= (async () => {
      try {
        await app.close();
      } finally {
        await realtime.server.gracefullyShutdown(false);
      }
    })());
  }
  try {
    const http = await app.listen({ host: loopback, port: config.httpPort });
    await realtime.server.listen(config.realtimePort, loopback);
    const address = realtime.transport.server?.address() as AddressInfo | null;
    if (!address) throw new Error("Transporte técnico indisponível.");
    ready = true;
    return { app, http, realtime: `http://${loopback}:${address.port}`, close };
  } catch (error) {
    await close();
    throw error;
  }
}
