import type { AddressInfo } from "node:net";
import { createApp } from "./app.js";
import { loopback, serverConfig } from "./config.js";
import { createRealtime } from "./realtime.js";
import { CharacterStore, databaseConfig } from "./database.js";
import { registerAccounts } from "./accounts.js";

export async function startServer(
  config = serverConfig(),
  logger = false,
  permitFixture?: (name: string) => boolean,
  clockFixture?: (elapsedSeconds: number) => number,
  database = databaseConfig(),
) {
  let ready = false;
  let cleanup: Promise<void> | undefined;
  const store = database ? new CharacterStore(database) : undefined;
  const realtime = createRealtime(permitFixture, clockFixture, store);
  const app = createApp(() => ready, logger);
  const authDiagnostics = registerAccounts(
    app,
    store,
    realtime.origins,
    realtime.world,
  );
  app.post("/api/v1/world/guest", async (request, reply) => {
    if (request.headers.origin && !realtime.origins.has(request.headers.origin))
      return reply.code(403).send({ code: "UNAVAILABLE" });
    if (!ready) return reply.code(503).send({ code: "UNAVAILABLE" });
    const outcome = await realtime.world.join(request.body);
    if ("code" in outcome)
      reply.code(
        outcome.code === "FULL" ||
          outcome.code === "NAME_TAKEN" ||
          outcome.code === "VERSION"
          ? 409
          : 400,
      );
    return outcome;
  });
  function close() {
    ready = false;
    return (cleanup ??= (async () => {
      try {
        await app.close();
      } finally {
        try {
          const notSaved = await realtime.world.shutdown();
          if (notSaved)
            app.log.warn({ notSaved }, "Checkpoints finais incompletos");
          await realtime.server.gracefullyShutdown(false);
        } finally {
          await store?.close();
        }
      }
    })());
  }
  try {
    const http = await app.listen({ host: loopback, port: config.httpPort });
    await realtime.server.listen(config.realtimePort, loopback);
    const address = realtime.transport.server?.address() as AddressInfo | null;
    if (!address) throw new Error("Transporte técnico indisponível.");
    await realtime.world.start();
    if (store)
      await store
        .start()
        .catch(() =>
          app.log.warn(
            "Persistência D04 indisponível. Convidados continuam ativos.",
          ),
        );
    ready = true;
    return {
      app,
      http,
      realtime: `http://${loopback}:${address.port}`,
      close,
      allowWebOrigin: realtime.allowWebOrigin,
      world: realtime.world.diagnostics,
      diagnostics: () => ({
        database: store?.diagnostics() ?? null,
        authentication: authDiagnostics(),
        persistence: realtime.world.persistenceDiagnostics(),
      }),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
