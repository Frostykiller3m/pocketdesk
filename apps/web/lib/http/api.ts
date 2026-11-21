import { ServiceError } from "../workspaces/service";

const json = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * CSRF guard for state-changing requests: the browser must say the request came from our own
 * origin. Fetch metadata first (all modern browsers), Origin header as fallback.
 */
export function isSameOrigin(req: Request, publicUrl: string | undefined): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = req.headers.get("origin");
  if (!origin || !publicUrl) return false;
  try {
    return new URL(origin).origin === new URL(publicUrl).origin;
  } catch {
    return false;
  }
}

export interface ApiDeps {
  getUserId: () => Promise<string | undefined>;
  publicUrl: string | undefined;
}

export async function apiHandler(
  req: Request,
  deps: ApiDeps,
  fn: (userId: string) => Promise<unknown>,
): Promise<Response> {
  if (req.method !== "GET" && !isSameOrigin(req, deps.publicUrl)) {
    return json(403, { error: "cross_origin" });
  }
  const userId = await deps.getUserId();
  if (!userId) return json(401, { error: "unauthenticated" });
  try {
    const result = await fn(userId);
    return result === undefined ? new Response(null, { status: 204 }) : json(200, result);
  } catch (err) {
    if (err instanceof ServiceError) {
      const status = {
        not_found: 404,
        invalid: 400,
        limit: 409,
        conflict: 409,
        worker_failed: 502,
      }[err.code];
      return json(status, { error: err.code, message: err.message });
    }
    console.error(err);
    return json(500, { error: "internal_error" });
  }
}
