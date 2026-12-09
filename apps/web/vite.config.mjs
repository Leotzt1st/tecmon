import { defineConfig } from "vite";

const value = process.env.TECMON_HTTP_PORT ?? "4317";
const webPort = process.env.TECMON_WEB_PORT ?? "5173";
if (!/^\d{1,5}$/.test(value) || Number(value) > 65535) {
  throw new Error("TECMON_HTTP_PORT inválida para o proxy local.");
}
if (!/^\d{1,5}$/.test(webPort) || Number(webPort) > 65535) {
  throw new Error("TECMON_WEB_PORT inválida para o cliente local.");
}

export default defineConfig({
  envPrefix: "TECMON_PUBLIC_",
  server: {
    host: "127.0.0.1",
    port: Number(webPort),
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:" + Number(value) },
  },
  preview: { host: "127.0.0.1", strictPort: true },
  build: { manifest: true },
});
