import { masterKeyFrom, unwrap, wrap } from "@/lib/crypto/wrap";
import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { readRepo } from "@/lib/repo/read-repo";
import { writeTour } from "@/lib/repo/tour";
import { aiFor, vault, workspaceService } from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export function GET(req: Request, { params }: { params: { id: string } }) {
  return apiHandler(req, appDeps, async (userId) => {
    const master = () => masterKeyFrom(process.env.VAULT_MASTER_KEY);
    return workspaceService().tour(
      userId,
      params.id,
      { wrap: (b, c) => wrap(master(), b, c), unwrap: (w, c) => unwrap(master(), w, c) },
      async (url) => {
        const secrets = await vault().reveal(userId);
        return writeTour(await aiFor(userId), await readRepo(url, { token: secrets.GITHUB_TOKEN }));
      },
    );
  });
}
