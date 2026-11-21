import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

/**
 * Wipe certificates: a record of what was destroyed, when and how. `sha256` is the hash of the
 * canonical JSON body; `signature` is an HMAC over that hash with a key derived from AUTH_SECRET,
 * so the server can later prove a certificate is genuine and unaltered.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function signingKey(secret: string): Buffer {
  if (!secret || secret.length < 16) throw new Error("AUTH_SECRET must be set (16+ chars)");
  return Buffer.from(hkdfSync("sha256", secret, "pocketdesk", "wipe-certificate-v1", 32));
}

export function sealCertificate(body: Record<string, unknown>, secret: string) {
  const sha256 = createHash("sha256").update(canonicalJson(body)).digest("hex");
  const signature = createHmac("sha256", signingKey(secret)).update(sha256).digest("hex");
  return { sha256, signature };
}

export function verifyCertificate(
  cert: { body: Record<string, unknown>; sha256: string; signature: string },
  secret: string,
): boolean {
  const { sha256, signature } = sealCertificate(cert.body, secret);
  const a = Buffer.from(`${sha256}:${signature}`);
  const b = Buffer.from(`${cert.sha256}:${cert.signature}`);
  return a.length === b.length && timingSafeEqual(a, b);
}
