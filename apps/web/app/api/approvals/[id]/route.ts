import { z } from "zod";
import { auth } from "@/lib/auth";
import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { approvalService } from "@/lib/workspaces/env";
import { ServiceError } from "@/lib/workspaces/service";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const body: unknown = await req.json().catch(() => null);
  return apiHandler(req, appDeps, async (userId) => {
    const parsed = z.object({ approve: z.boolean() }).safeParse(body);
    if (!parsed.success) throw new ServiceError("invalid", "Invalid request");
    if ((await auth())?.lab)
      throw new ServiceError("invalid", "Approve AI actions from your own device");
    if (!(await approvalService().decide(userId, params.id, parsed.data.approve)))
      throw new ServiceError("not_found", "That request is gone (decided already or expired)");
    return { ok: true };
  });
}
