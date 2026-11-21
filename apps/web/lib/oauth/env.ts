import { getDb } from "../db/client";
import { RateLimiter } from "../http/rate-limit";
import { OAuthError, OAuthService } from "./oauth";

let svc: OAuthService | undefined;
export const issuer = () =>
  (process.env.PUBLIC_URL ?? process.env.AUTH_URL ?? "http://localhost:3000").replace(/\/+$/, "");
export const oauthService = () => (svc ??= new OAuthService(getDb(), issuer()));

export const registerLimiter = new RateLimiter(20, 60 * 60_000);
export const tokenLimiter = new RateLimiter(60, 60_000);

/** Bearer-only endpoints (no cookies), so any origin may call them. */
export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
  "Access-Control-Max-Age": "600",
};

export const preflight = () => new Response(null, { status: 204, headers: CORS });

export function json(status: number, body: unknown, extra: Record<string, string> = {}) {
  return Response.json(body, {
    status,
    headers: { ...CORS, "Cache-Control": "no-store", Pragma: "no-cache", ...extra },
  });
}

export function oauthErrorResponse(err: unknown): Response {
  if (err instanceof OAuthError) {
    const status = err.code === "invalid_client" ? 401 : 400;
    return json(status, err.toJSON());
  }
  console.error("[pocketdesk] oauth error", err);
  return json(500, { error: "server_error" });
}

/** application/x-www-form-urlencoded (the standard) or JSON. */
export async function readForm(req: Request): Promise<Record<string, string | undefined>> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(body).map(([k, v]) => [k, typeof v === "string" ? v : undefined]),
    );
  }
  const text = await req.text();
  return Object.fromEntries(new URLSearchParams(text));
}
