import { describe, expect, it } from "vitest";
import { isDiagnosticMessage } from "../../packages/validation/src/diagnostic.js";

describe("contrato sintético", () => {
  it("aceita nonce ASCII alfanumérico com até 32 caracteres", () => {
    expect(isDiagnosticMessage({ nonce: "d00" })).toBe(true);
    expect(isDiagnosticMessage({ nonce: "a".repeat(32) })).toBe(true);
  });

  it.each([
    null,
    [],
    {},
    { nonce: 1 },
    { nonce: "" },
    { nonce: "a".repeat(33) },
    { nonce: "d00!" },
    { nonce: "d00", extra: true },
  ])("rejeita formato inválido %#", (value) =>
    expect(isDiagnosticMessage(value)).toBe(false),
  );
});
