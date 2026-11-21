import { handleWsAuth } from "@/lib/ws/handlers";
import { accessChecker, wsEnv } from "@/lib/ws/env";
import { activityTracker } from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";

/** Internal: called by Caddy's forward_auth. Blocked on the public sites in the Caddyfile. */
export function GET(req: Request): Promise<Response> {
  return handleWsAuth(accessChecker(), wsEnv(), req.headers, activityTracker());
}
