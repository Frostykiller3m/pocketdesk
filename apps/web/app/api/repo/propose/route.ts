import { z } from "zod";
import { recordAudit } from "@/lib/auth/audit";
import { getDb } from "@/lib/db/client";
import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { proposeEnvironment } from "@/lib/repo/propose";
import { readRepo } from "@/lib/repo/read-repo";
import { aiFor, vault, workerClient } from "@/lib/workspaces/env";
import { ServiceError } from "@/lib/workspaces/service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Read a GitHub repo and ask Claude for an environment config. Nothing runs here. */
export async function POST(req: Request) {
  const body: unknown = await req.json().catch(() => null);
  return apiHandler(req, appDeps, async (userId) => {
    const parsed = z.object({ url: z.string().min(1).max(300) }).safeParse(body);
    if (!parsed.success) throw new ServiceError("invalid", "Paste a GitHub repository URL");
    const secrets = await vault().reveal(userId);
    const snapshot = await readRepo(parsed.data.url, { token: secrets.GITHUB_TOKEN });
    const proposal = await proposeEnvironment(
      await aiFor(userId),
      snapshot,
      await workerClient().templates(),
    );
    await recordAudit(getDb(), {
      userId,
      action: "repo.proposed",
      target: `${snapshot.owner}/${snapshot.repo}@${snapshot.sha}`,
    });
    return {
      repo: {
        url: `https://github.com/${snapshot.owner}/${snapshot.repo}`,
        owner: snapshot.owner,
        name: snapshot.repo,
        ref: snapshot.ref,
        sha: snapshot.sha,
        filesRead: snapshot.files.map((f) => f.path),
        skipped: snapshot.skipped,
      },
      ...proposal,
    };
  });
}
