import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { workspaceService } from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";

export function DELETE(req: Request, { params }: { params: { id: string } }) {
  return apiHandler(req, appDeps, (userId) => workspaceService().delete(userId, params.id));
}
