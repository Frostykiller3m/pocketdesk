import { EnvironmentConfig } from "@pocketdesk/core";
import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { proposeFix } from "@/lib/repo/fix";
import { aiFor, workspaceService } from "@/lib/workspaces/env";
import { ServiceError } from "@/lib/workspaces/service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Claude proposes a corrected config from the failed log. Nothing changes until the user approves (PUT config). */
export function POST(req: Request, { params }: { params: { id: string } }) {
  return apiHandler(req, appDeps, async (userId) => {
    const svc = workspaceService();
    const w = (await svc.list(userId)).find((x) => x.id === params.id);
    if (!w?.config) throw new ServiceError("not_found", "Workspace not found");
    if (w.setupStatus !== "failed") throw new ServiceError("conflict", "Setup hasn't failed");
    const { lines } = await svc.setup(userId, params.id);
    const current = EnvironmentConfig.parse(w.config);
    return { current, ...(await proposeFix(await aiFor(userId), current, lines)) };
  });
}
