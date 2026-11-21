import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { certificateView } from "@/lib/wipe/burn";
import { burnService } from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const body: unknown = await req.json().catch(() => null);
  return apiHandler(req, appDeps, async (userId) => ({
    certificate: certificateView(await burnService().burnWorkspace(userId, params.id, body)),
  }));
}
