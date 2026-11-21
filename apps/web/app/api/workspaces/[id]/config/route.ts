import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { workspaceService } from "@/lib/workspaces/env";
import { toView } from "@/lib/workspaces/service";

export const dynamic = "force-dynamic";

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const body: unknown = await req.json().catch(() => null);
  return apiHandler(req, appDeps, async (userId) => ({
    workspace: toView(await workspaceService().replaceConfig(userId, params.id, body)),
  }));
}
