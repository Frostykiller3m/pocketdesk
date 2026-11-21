import { RateLimiter } from "@/lib/http/rate-limit";
import { buildMcpServer } from "@/lib/mcp/server";
import { getSession, newSession } from "@/lib/mcp/sessions";
import { CORS, issuer, oauthService, preflight } from "@/lib/oauth/env";
import { getDb } from "@/lib/db/client";
import {
  approvalService,
  recapService,
  workerClient,
  workspaceService,
} from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;
export const OPTIONS = preflight;

// Per connection: 120 calls a minute, 30 of them actions.
const limits = { all: new RateLimiter(120, 60_000), act: new RateLimiter(30, 60_000) };

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const rpcError = (status: number, message: string, extra: Record<string, string> = {}) =>
  withCors(
    Response.json(
      { jsonrpc: "2.0", error: { code: -32000, message }, id: null },
      { status, headers: extra },
    ),
  );

/** Remote MCP server (Streamable HTTP), OAuth bearer tokens only — never cookies. */
async function handle(req: Request): Promise<Response> {
  const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const info = await oauthService().verifyAccess(bearer);
  if (!info) {
    return rpcError(401, "Sign in to Pocketdesk to connect", {
      "WWW-Authenticate": `Bearer resource_metadata="${issuer()}/.well-known/oauth-protected-resource/mcp"`,
    });
  }
  const sid = req.headers.get("mcp-session-id");
  let entry = sid ? getSession(sid) : undefined;
  if (sid && !entry) return rpcError(404, "Session not found; start a new one");
  if (entry && entry.userId !== info.userId)
    return rpcError(403, "This session belongs to someone else");
  if (!entry) {
    if (req.method !== "POST") return rpcError(400, "Start with an initialize request");
    entry = await newSession({ userId: info.userId, grantId: info.grantId }, () =>
      buildMcpServer(
        { userId: info.userId, grantId: info.grantId, clientName: info.clientName },
        {
          db: getDb(),
          workspaces: workspaceService(),
          worker: workerClient(),
          recaps: recapService(),
          approvals: approvalService(),
          limits,
          publicUrl: issuer(),
        },
      ),
    );
  }
  const res = await entry.transport.handleRequest(req, {
    authInfo: {
      token: bearer!,
      clientId: info.clientId,
      scopes: info.scopes,
      expiresAt: info.expiresAt,
      resource: new URL(oauthService().resource),
      extra: { userId: info.userId, grantId: info.grantId },
    },
  });
  return withCors(res);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
