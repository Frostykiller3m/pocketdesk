import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { workerClient } from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return apiHandler(req, appDeps, async () => ({ templates: await workerClient().templates() }));
}
