import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Envelope encryption for small secrets (home keys now, vault entries in M2-T5).
 * Format: "v1." + base64url(iv[12] | tag[16] | ciphertext). AES-256-GCM, with `context` bound in
 * as associated data so a wrapped value can't be moved to another user or purpose.
 */
const VERSION = "v1";

export function masterKeyFrom(b64: string | undefined): Buffer {
  const key = Buffer.from(b64 ?? "", "base64");
  if (key.length !== 32) {
    throw new Error("VAULT_MASTER_KEY must be 32 bytes, base64 (openssl rand -base64 32)");
  }
  return key;
}

export function wrap(master: Buffer, plaintext: Buffer, context: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", master, iv);
  c.setAAD(Buffer.from(context));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return `${VERSION}.${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url")}`;
}

export function unwrap(master: Buffer, wrapped: string, context: string): Buffer {
  const [version, body] = wrapped.split(".");
  if (version !== VERSION || !body) throw new Error("unsupported wrapped value");
  const raw = Buffer.from(body, "base64url");
  if (raw.length < 29) throw new Error("wrapped value too short");
  const d = createDecipheriv("aes-256-gcm", master, raw.subarray(0, 12));
  d.setAAD(Buffer.from(context));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
}
