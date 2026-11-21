import { and, eq } from "drizzle-orm";
import { WorkspaceId } from "@pocketdesk/core";
import type { Db } from "../db/client";
import { workspaces } from "../db/schema";
import type { ActivityTracker } from "../workspaces/reaper";
import type { AccessChecker } from "./access";
import {
  signWsToken,
  upstreamFor,
  verifyWsToken,
  workspaceIdFromPath,
  WS_CLAIM_MAX_AGE_S,
  WS_COOKIE,
  WS_TOKEN_TTL_S,
} from "./token";

/** code-server's port; used when the template's own port can't be looked up. */
const DEFAULT_UI_PORT = 8080;

export interface WsEnv {
  secret: string;
  /** e.g. https://ws.pocketdesk.localhost */
  workspaceUrl: string;
  /** The template's UI port (code-server 8080, KasmVNC desktop 6901). */
  uiPortFor?: (template: string) => Promise<number | undefined>;
}

const noStore = { "Cache-Control": "no-store" };

/** App origin: GET /api/workspaces/:id/open — ownership check, then hand off to the workspace origin. */
export async function handleOpen(
  db: Db,
  env: WsEnv,
  userId: string | undefined,
  workspaceId: string,
  lab = false,
): Promise<Response> {
  if (!userId) return new Response("Sign in first", { status: 401, headers: noStore });
  if (!WorkspaceId.safeParse(workspaceId).success) {
    return new Response("Not found", { status: 404, headers: noStore });
  }
  const [ws] = await db
    .select({
      status: workspaces.status,
      labMode: workspaces.labMode,
      template: workspaces.template,
    })
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), eq(workspaces.ownerId, userId)))
    .limit(1);
  if (!ws) return new Response("Not found", { status: 404, headers: noStore });
  if (ws.status !== "running") {
    return new Response("Workspace is not running", { status: 409, headers: noStore });
  }
  // A shared computer only opens workspaces started in Lab mode (downloads/uploads off).
  if (lab && !ws.labMode) {
    return new Response("Stop this workspace, then start it here for Lab mode.", {
      status: 409,
      headers: noStore,
    });
  }
  const port = (await env.uiPortFor?.(ws.template).catch(() => undefined)) ?? DEFAULT_UI_PORT;
  const token = signWsToken({ workspaceId, userId, port }, env.secret);
  const url = new URL("/pd-claim", env.workspaceUrl);
  url.searchParams.set("t", token);
  return new Response(null, { status: 303, headers: { ...noStore, Location: url.toString() } });
}

/** Workspace origin: GET /pd-claim?t=… — store the token as a path-scoped cookie, then redirect. */
export function handleClaim(env: WsEnv, token: string | null): Response {
  const payload = verifyWsToken(token ?? undefined, env.secret);
  const fresh = payload && Math.floor(Date.now() / 1000) - payload.iat <= WS_CLAIM_MAX_AGE_S;
  if (!payload || !fresh)
    return new Response("Link expired. Open the workspace again.", {
      status: 401,
      headers: noStore,
    });
  const path = `/ws/${payload.w}/`;
  const cookie = [
    `${WS_COOKIE}=${token}`,
    `Path=${path}`,
    `Max-Age=${WS_TOKEN_TTL_S}`,
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
  ].join("; ");
  return new Response(null, {
    status: 303,
    headers: { ...noStore, "Set-Cookie": cookie, Location: path, "Referrer-Policy": "no-referrer" },
  });
}

function readCookie(header: string | null, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

/**
 * Caddy forward_auth: GET /api/ws-auth with X-Forwarded-Uri and the browser's cookies.
 * 2xx + X-Pocketdesk-Upstream lets the request through; anything else blocks it.
 */
export async function handleWsAuth(
  access: AccessChecker,
  env: WsEnv,
  headers: Headers,
  activity?: ActivityTracker,
): Promise<Response> {
  const workspaceId = workspaceIdFromPath(headers.get("x-forwarded-uri"));
  if (!workspaceId) return new Response(null, { status: 404, headers: noStore });
  const payload = verifyWsToken(readCookie(headers.get("cookie"), WS_COOKIE), env.secret);
  if (!payload || payload.w !== workspaceId)
    return new Response(null, { status: 401, headers: noStore });
  if (!(await access.canAccess(payload.u, workspaceId))) {
    return new Response(null, { status: 403, headers: noStore });
  }
  // Feeds the idle timer; throttled to one DB write per minute per workspace.
  await activity?.touch(workspaceId).catch(() => undefined);
  return new Response(null, {
    status: 200,
    headers: { ...noStore, "X-Pocketdesk-Upstream": upstreamFor(payload) },
  });
}
