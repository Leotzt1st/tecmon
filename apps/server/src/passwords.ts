import { argon2, randomBytes, timingSafeEqual } from "node:crypto";

export const passwordPolicy = {
  memory: 32768,
  passes: 3,
  parallelism: 1,
  tagLength: 32,
};
const prefix = "argon2id$v=19$m=32768,t=3,p=1$";

export function validPassword(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 256 &&
    [...value].length >= 15 &&
    [...value].length <= 128 &&
    Buffer.byteLength(value) <= 512 &&
    !/[\p{Cs}\u0000]/u.test(value)
  );
}

function derive(message: string, nonce: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2(
      "argon2id",
      { ...passwordPolicy, message, nonce },
      (error, digest) => {
        if (error) reject(error);
        else resolve(digest);
      },
    );
  });
}
export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const digest = await derive(password, salt);
  return (
    prefix + salt.toString("base64url") + "$" + digest.toString("base64url")
  );
}
export async function verifyPassword(password: string, stored: string) {
  if (!stored.startsWith(prefix)) return false;
  const [salt, hash, extra] = stored.slice(prefix.length).split("$");
  if (
    extra !== undefined ||
    !/^[A-Za-z0-9_-]{22}$/.test(salt) ||
    !/^[A-Za-z0-9_-]{43}$/.test(hash)
  )
    return false;
  return timingSafeEqual(
    await derive(password, Buffer.from(salt, "base64url")),
    Buffer.from(hash, "base64url"),
  );
}
