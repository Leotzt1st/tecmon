import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  hashPassword,
  validPassword,
  verifyPassword,
} from "../../apps/server/src/passwords.js";

describe("contrato de senhas D04", () => {
  it("aceita frases, Unicode válido e os limites inclusivos de tamanho", () => {
    for (const value of [
      "frase sintética com espaços",
      "a".repeat(15),
      "🧪".repeat(128),
    ]) {
      expect(validPassword(value)).toBe(true);
    }
    for (const value of [
      "a".repeat(14),
      "a".repeat(129),
      "a".repeat(15) + "\u0000",
      "a".repeat(15) + "\ud800",
      123,
    ]) {
      expect(validPassword(value)).toBe(false);
    }
  });

  it("gera salt individual com parâmetros versionados e verifica a senha exata", async () => {
    const sample = randomBytes(24).toString("base64url") + " ";
    const [first, second] = await Promise.all([
      hashPassword(sample),
      hashPassword(sample),
    ]);
    expect(first).toMatch(/^argon2id\$v=19\$m=32768,t=3,p=1\$/);
    expect(first).not.toBe(second);
    expect(await verifyPassword(sample, first)).toBe(true);
    expect(await verifyPassword(sample.trimEnd(), first)).toBe(false);
    expect(await verifyPassword(sample, first + "$extra")).toBe(false);
  });
});
