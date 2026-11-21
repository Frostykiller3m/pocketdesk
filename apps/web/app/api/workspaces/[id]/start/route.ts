import { auth } from "@/lib/auth";
import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { workspaceService } from "@/lib/workspaces/env";
import { toView } from "@/lib/workspaces/service";

export const dynamic = "force-dynamic";

export function POST(req: Request, { params }: { params: { id: string } }) {
  return apiHandler(req, appDeps, async (userId) => ({
    workspace: toView(
      await workspaceService().start(userId, params.id, { lab: (await auth())?.lab === true }),
    ),
  }));
}
