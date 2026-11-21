import { getDb } from "../db/client";
import { RateLimiter } from "../http/rate-limit";
import { QrError, QrLoginService } from "./qr";

let svc: QrLoginService | undefined;
export const qrService = () => (svc ??= new QrLoginService(getDb()));

export const publicUrl = () =>
  process.env.PUBLIC_URL ?? process.env.AUTH_URL ?? "http://localhost:3000";
export const secureCookies = () => publicUrl().startsWith("https://");

/** Per-IP: new requests and claims. Per-user: lookups/decisions (stops code guessing). */
export const createLimiter = new RateLimiter(10, 60_000);
export const claimLimiter = new RateLimiter(30, 60_000);
export const lookupLimiter = new RateLimiter(20, 60_000);

export const POLL_COOKIE = "pdqr";
export function pollCookie(secret: string, maxAgeS: number) {
  return `${POLL_COOKIE}=${secret}; Path=/api/qr; HttpOnly; SameSite=Strict; Max-Age=${maxAgeS}${secureCookies() ? "; Secure" : ""}`;
}
export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

const STATUS: Record<QrError["code"], number> = {
  not_found: 404,
  expired: 410,
  used: 409,
  denied: 403,
  forbidden: 403,
  pending: 409,
};
export function qrErrorResponse(err: unknown): Response {
  if (err instanceof QrError)
    return Response.json(
      { error: err.code, message: err.message },
      { status: STATUS[err.code], headers: { "Cache-Control": "no-store" } },
    );
  console.error(err);
  return Response.json({ error: "internal_error" }, { status: 500 });
}
