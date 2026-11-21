import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { vault } from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";

export function DELETE(req: Request, { params }: { params: { name: string } }) {
  return apiHandler(req, appDeps, (userId) => vault().remove(userId, params.name));
}
