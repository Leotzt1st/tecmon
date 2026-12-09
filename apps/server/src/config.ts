export const loopback = "127.0.0.1";

export function localPort(
  value: string | undefined,
  fallback: number,
  key: string,
) {
  if (value === undefined) return fallback;
  if (!/^[0-9]{1,5}$/.test(value) || Number(value) > 65535) {
    throw new Error(`${key}: informe uma porta entre 0 e 65535.`);
  }
  return Number(value);
}

export function serverConfig(env = process.env) {
  const httpPort = localPort(env.TECMON_HTTP_PORT, 4317, "TECMON_HTTP_PORT");
  const realtimePort = localPort(
    env.TECMON_REALTIME_PORT,
    0,
    "TECMON_REALTIME_PORT",
  );
  if (httpPort !== 0 && httpPort === realtimePort)
    throw new Error("Portas HTTP e WebSocket devem ser distintas.");
  return { httpPort, realtimePort };
}
