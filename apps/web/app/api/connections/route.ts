import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { closeSessions } from "@/lib/mcp/sessions";
import { oauthService } from "@/lib/oauth/env";

export const dynamic = "force-dynamic";

/** "Connected AI apps". */
export function GET(req: Request) {
  return apiHandler(req, appDeps, async (userId) => ({
    connections: await oauthService().listGrants(userId),
  }));
}

/** "Kill all agent access": revoke every connection and drop live MCP sessions. */
export function DELETE(req: Request) {
  return apiHandler(req, appDeps, async (userId) => {
    const revoked = await oauthService().revokeAll(userId);
    closeSessions({ userId });
    return { revoked };
  });
}
