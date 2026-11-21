import { handleClaim } from "@/lib/ws/handlers";
import { wsEnv } from "@/lib/ws/env";

export const dynamic = "force-dynamic";

/** Served on the workspace origin only (Caddy routes it there). */
export function GET(req: Request): Response {
  return handleClaim(wsEnv(), new URL(req.url).searchParams.get("t"));
}
