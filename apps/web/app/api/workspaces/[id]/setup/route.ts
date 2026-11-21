import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { workspaceService } from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";

export function GET(req: Request, { params }: { params: { id: string } }) {
  return apiHandler(req, appDeps, (userId) => workspaceService().setup(userId, params.id));
}
