import { z } from "zod";
import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { recapService } from "@/lib/workspaces/env";
import { ServiceError } from "@/lib/workspaces/service";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return apiHandler(req, appDeps, async (userId) => ({
    recapEnabled: await recapService().enabled(userId),
  }));
}

export async function PUT(req: Request) {
  const body: unknown = await req.json().catch(() => null);
  return apiHandler(req, appDeps, async (userId) => {
    const parsed = z.object({ recapEnabled: z.boolean() }).safeParse(body);
    if (!parsed.success) throw new ServiceError("invalid", "Invalid settings");
    await recapService().setEnabled(userId, parsed.data.recapEnabled);
    return { recapEnabled: parsed.data.recapEnabled };
  });
}
