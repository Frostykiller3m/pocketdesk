import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { closeSessions } from "@/lib/mcp/sessions";
import { oauthService } from "@/lib/oauth/env";
import { certificateView } from "@/lib/wipe/burn";
import { burnService } from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body: unknown = await req.json().catch(() => null);
  return apiHandler(req, appDeps, async (userId) => {
    const cert = await burnService().burnEverything(userId, body);
    // Nothing left for an agent to see; cut every AI connection too.
    await oauthService().revokeAll(userId);
    closeSessions({ userId });
    return { certificate: certificateView(cert) };
  });
}
