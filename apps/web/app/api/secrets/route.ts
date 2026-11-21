import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { vault } from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";

/** Names and dates only; values are never sent back to the browser. */
export function GET(req: Request) {
  return apiHandler(req, appDeps, async (userId) => ({ secrets: await vault().list(userId) }));
}

export async function PUT(req: Request) {
  const body: unknown = await req.json().catch(() => null);
  return apiHandler(req, appDeps, async (userId) => ({ secret: await vault().set(userId, body) }));
}
