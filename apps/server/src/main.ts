import { startServer } from "./runtime.js";
import { localPort, loopback } from "./config.js";

try {
  const server = await startServer(undefined, true);
  server.allowWebOrigin(
    `http://${loopback}:${localPort(process.env.TECMON_WEB_PORT, 5173, "TECMON_WEB_PORT")}`,
  );
  console.log(`TECMON HTTP ${server.http} | WS ${server.realtime}`);
  async function close() {
    try {
      await server.close();
    } catch {
      console.error("Falha ao encerrar o servidor local.");
      process.exitCode = 1;
    }
  }
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, close);
} catch (error) {
  console.error(
    error instanceof Error && "code" in error && error.code === "EADDRINUSE"
      ? "Porta em uso. Configure outra porta TECMON_HTTP_PORT ou TECMON_REALTIME_PORT."
      : error instanceof Error
        ? error.message
        : "Falha na inicialização local.",
  );
  process.exitCode = 1;
}
