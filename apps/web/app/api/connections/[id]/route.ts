import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { closeSessions } from "@/lib/mcp/sessions";
import { oauthService } from "@/lib/oauth/env";
import { ServiceError } from "@/lib/workspaces/service";

export const dynamic = "force-dynamic";

export function DELETE(req: Request, { params }: { params: { id: string } }) {
  return apiHandler(req, appDeps, async (userId) => {
    if (!(await oauthService().revokeGrant(userId, params.id)))
      throw new ServiceError("not_found", "No such connection");
    closeSessions({ grantId: params.id });
    return undefined;
  });
}
