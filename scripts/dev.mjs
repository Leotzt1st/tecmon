import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { startServer } from "../apps/server/dist/runtime.js";
import { localPort } from "../apps/server/dist/config.js";

let server;
let web;
let cleanup;
let stopping = false;
function shutdown() {
  stopping = true;
  return (cleanup ??= (async () => {
    try {
      await web?.close();
    } finally {
      await server?.close();
    }
  })());
}
try {
  const port = localPort(process.env.TECMON_WEB_PORT, 5173, "TECMON_WEB_PORT");
  server = await startServer(undefined, true);
  web = await createServer({
    root: fileURLToPath(new URL("../apps/web", import.meta.url)),
    server: {
      port,
      proxy: {
        "/api": server.http,
        "/realtime": {
          target: server.realtime,
          ws: true,
          rewrite: (path) => path.slice("/realtime".length),
        },
      },
    },
  });
  await web.listen();
  server.allowWebOrigin(`http://127.0.0.1:${web.httpServer.address().port}`);
  console.log(`TECMON HTTP ${server.http} | WS ${server.realtime}`);
  web.printUrls();
  const close = () =>
    void shutdown().catch(() => {
      console.error("Falha ao encerrar processos locais.");
      process.exitCode = 1;
    });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, close);
  if (process.env.TECMON_DEV_STDIN === "1" && !stopping) {
    process.stdin.resume();
    process.stdin.once("end", close);
  }
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Falha na inicialização local.",
  );
  await shutdown();
  process.exitCode = 1;
}
