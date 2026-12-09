import { expect, test } from "vitest";
import { envelope, parsePing } from "../../packages/protocol/src/index.js";
import { serverConfig } from "../../apps/server/src/config.js";

const valid = envelope("technical.ping", "request-01", { nonce: "a4" });
test("preserva a correlação da mensagem válida", () =>
  expect(parsePing(valid)).toEqual(valid));
test.each([
  [{ ...valid, version: 2 }, "VERSION_MISMATCH"],
  [{ ...valid, type: "unknown" }, "UNKNOWN_TYPE"],
  [{ ...valid, payload: { nonce: 42 } }, "INVALID_MESSAGE"],
  [{ ...valid, payload: { nonce: "x".repeat(33) } }, "INVALID_MESSAGE"],
  [{ ...valid, payload: { nonce: "x", extra: 1 } }, "INVALID_MESSAGE"],
  [null, "INVALID_MESSAGE"],
  [{ ...valid, requestId: "a".repeat(65) }, "INVALID_MESSAGE"],
])("rejeita entrada inválida %#", (message, code) => {
  expect(parsePing(message)).toMatchObject({
    type: "protocol.error",
    payload: { code },
  });
});
test("valida configuração de loopback", () => {
  expect(
    serverConfig({ TECMON_HTTP_PORT: "0", TECMON_REALTIME_PORT: "0" }),
  ).toEqual({ httpPort: 0, realtimePort: 0 });
  for (const value of ["-1", "99999", "abc", " 2", "5e2", ""]) {
    expect(() => serverConfig({ TECMON_HTTP_PORT: value })).toThrow(
      "TECMON_HTTP_PORT",
    );
  }
  expect(() =>
    serverConfig({ TECMON_HTTP_PORT: "4317", TECMON_REALTIME_PORT: "4317" }),
  ).toThrow();
});
