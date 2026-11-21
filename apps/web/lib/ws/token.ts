import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { WorkspaceId } from "@pocketdesk/core";

/**
 * Workspace access token. Issued by the app origin after an ownership check, carried to the
 * workspace origin once in the URL, then stored there as an HttpOnly cookie scoped to /ws/<id>/.
 * Format: base64url(json payload) + "." + base64url(HMAC-SHA256).
 */
export interface WsTokenPayload {
  /** workspace id */
  w: string;
  /** user id */
  u: string;
  /** upstream UI port inside the container */
  p: number;
  /** issued at / expires at, unix seconds */
  iat: number;
  exp: number;
}

export const WS_COOKIE = "pdws";
export const WS_TOKEN_TTL_S = 8 * 60 * 60;
/** The one-time claim link must be used quickly. */
export const WS_CLAIM_MAX_AGE_S = 60;

function key(secret: string): Buffer {
  if (!secret || secret.length < 16) throw new Error("AUTH_SECRET must be set (16+ chars)");
  return Buffer.from(hkdfSync("sha256", secret, "pocketdesk", "ws-token-v1", 32));
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signWsToken(
  input: { workspaceId: string; userId: string; port: number },
  secret: string,
  now = Math.floor(Date.now() / 1000),
): string {
  const payload: WsTokenPayload = {
    w: input.workspaceId,
    u: input.userId,
    p: input.port,
    iat: now,
    exp: now + WS_TOKEN_TTL_S,
  };
  const body = b64(JSON.stringify(payload));
  const mac = createHmac("sha256", key(secret)).update(body).digest();
  return `${body}.${b64(mac)}`;
}

export function verifyWsToken(
  token: string | undefined,
  secret: string,
  now = Math.floor(Date.now() / 1000),
): WsTokenPayload | null {
  if (!token || token.length > 2048) return null;
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const expected = createHmac("sha256", key(secret)).update(body).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let payload: WsTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as WsTokenPayload;
  } catch {
    return null;
  }
  if (!WorkspaceId.safeParse(payload.w).success) return null;
  if (typeof payload.u !== "string" || !Number.isInteger(payload.p)) return null;
  if (payload.p < 1 || payload.p > 65535) return null;
  if (typeof payload.exp !== "number" || payload.exp <= now) return null;
  return payload;
}

/** "/ws/<id>/anything" -> "<id>", else null. Only ids that pass WorkspaceId. */
export function workspaceIdFromPath(path: string | null | undefined): string | null {
  const m = /^\/ws\/([^/?#]+)(?:\/|$)/.exec(path ?? "");
  if (!m?.[1]) return null;
  return WorkspaceId.safeParse(m[1]).success ? m[1] : null;
}

export function upstreamFor(payload: WsTokenPayload): string {
  return `pd-ws-${payload.w}:${payload.p}`;
}
