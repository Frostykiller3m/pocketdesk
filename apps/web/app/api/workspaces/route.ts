import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { workspaceService } from "@/lib/workspaces/env";
import { toView } from "@/lib/workspaces/service";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return apiHandler(req, appDeps, async (userId) => {
    const svc = workspaceService();
    const rows = await svc.list(userId);
    const fresh = await Promise.all(
      rows.map((w) => (w.status === "running" ? svc.reconcile(userId, w.id) : w)),
    );
    return { workspaces: fresh.map(toView) };
  });
}

export async function POST(req: Request) {
  const body: unknown = await req.json().catch(() => null);
  return apiHandler(req, appDeps, async (userId) => ({
    workspace: toView(await workspaceService().create(userId, body)),
  }));
}
