import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { certificateView } from "@/lib/wipe/burn";
import { burnService } from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return apiHandler(req, appDeps, async (userId) => ({
    certificates: (await burnService().list(userId)).map(certificateView),
  }));
}
