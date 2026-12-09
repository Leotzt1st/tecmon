import assert from "node:assert/strict";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { createWriteStream } from "node:fs";
import { open } from "node:fs/promises";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

const legacyPrefix = Buffer.from("TECMON-D04-A256GCM-1\0");
const streamingPrefix = Buffer.from("TECMON-D04-A256GCM-2\0");
const nonceBytes = 12;
const tagBytes = 16;
const hashBytes = 32;
const maxMetadata = 2048;
const maxLegacyBytes = 32 * 1024 * 1024 + 4096;

function keyBytes(key) {
  assert.match(key, /^[a-f0-9]{64}$/);
  return Buffer.from(key, "hex");
}

export async function writeArchive(source, file, key, metadata, signal) {
  const header = Buffer.from(JSON.stringify(metadata));
  assert.ok(header.length > 0 && header.length <= maxMetadata);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(header.length);
  const nonce = randomBytes(nonceBytes);
  const aad = Buffer.concat([streamingPrefix, length, header, nonce]);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(key), nonce, {
    authTagLength: tagBytes,
  });
  cipher.setAAD(aad);
  await pipeline(
    source,
    async function* (input) {
      const hash = createHash("sha256");
      yield aad;
      for await (const chunk of input) {
        hash.update(chunk);
        yield cipher.update(chunk);
      }
      yield Buffer.concat([
        cipher.update(hash.digest()),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
    },
    createWriteStream(file, { mode: 0o600, flags: "wx" }),
    { signal },
  );
}

export async function verifyArchive(file, key, destination, signal) {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    async function read(position, length) {
      const bytes = Buffer.alloc(length);
      const { bytesRead } = await handle.read(bytes, 0, length, position);
      assert.equal(bytesRead, length, "Arquivo de backup incompleto.");
      return bytes;
    }

    const prefixLength = streamingPrefix.length;
    const format = await read(0, prefixLength);
    const legacy = format.equals(legacyPrefix);
    assert.ok(
      legacy || format.equals(streamingPrefix),
      "Formato de backup inválido.",
    );
    assert.ok(
      !legacy || size <= maxLegacyBytes,
      "Backup legado excede seu limite.",
    );
    const length = (await read(prefixLength, 2)).readUInt16BE();
    assert.ok(length > 0 && length <= maxMetadata);
    const headerEnd = prefixLength + 2 + length;
    const dataStart = headerEnd + nonceBytes;
    const tagStart = size - tagBytes;
    assert.ok(
      tagStart > dataStart + (legacy ? 0 : hashBytes),
      "Arquivo de backup incompleto.",
    );
    const aad = await read(0, dataStart);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      keyBytes(key),
      aad.subarray(headerEnd),
      { authTagLength: tagBytes },
    );
    decipher.setAAD(aad);
    decipher.setAuthTag(await read(tagStart, tagBytes));

    let result;
    async function* cleartext() {
      const digest = createHash("sha256");
      let tail = Buffer.alloc(0);
      function consume(chunk) {
        if (legacy) {
          digest.update(chunk);
          return chunk;
        }
        const combined = Buffer.concat([tail, chunk]);
        const cutoff = Math.max(0, combined.length - hashBytes);
        const data = combined.subarray(0, cutoff);
        tail = combined.subarray(cutoff);
        digest.update(data);
        return data;
      }
      for await (const chunk of handle.createReadStream({
        start: dataStart,
        end: tagStart - 1,
        autoClose: false,
        signal,
      })) {
        const data = consume(decipher.update(chunk));
        if (data.length) yield data;
      }
      const final = consume(decipher.final());
      if (final.length) yield final;
      const metadata = JSON.parse(
        aad.subarray(prefixLength + 2, headerEnd).toString("utf8"),
      );
      const sha256 = digest.digest("hex");
      assert.equal(
        sha256,
        legacy ? metadata.sha256 : tail.toString("hex"),
        "Checksum do backup divergente.",
      );
      assert.ok(
        Number.isFinite(Date.parse(metadata.createdAt)),
        "Data do backup inválida.",
      );
      result = {
        metadata,
        sha256,
        version: legacy ? 1 : 2,
        protectedBytes: size,
      };
    }
    await pipeline(
      Readable.from(cleartext()),
      destination ??
        new Writable({
          write(_chunk, _encoding, done) {
            done();
          },
        }),
      { signal },
    );
    assert.ok(result);
    return result;
  } finally {
    await handle.close();
  }
}
