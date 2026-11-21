import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { approvalService } from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";

/** Pending agent approvals for the signed-in user. */
export function GET(req: Request) {
  return apiHandler(req, appDeps, async (userId) => ({
    approvals: (await approvalService().pending(userId)).map((a) => ({
      id: a.id,
      clientName: a.clientName,
      workspaceId: a.workspaceId,
      kind: a.kind,
      detail: a.detail,
      reasons: a.reasons,
      createdAt: a.createdAt.toISOString(),
      expiresAt: a.expiresAt.toISOString(),
    })),
  }));
}
