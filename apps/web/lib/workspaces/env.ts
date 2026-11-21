import { getOrCreateHomeKey } from "../crypto/home-key";
import { masterKeyFrom } from "../crypto/wrap";
import { getDb } from "../db/client";
import { ApprovalService } from "../mcp/approvals";
import { PushService } from "../push/push";
import { senderFromEnv } from "../push/web-push-sender";
import { RecapService } from "../recap/recap";
import { Vault } from "../vault/vault";
import { BurnService } from "../wipe/burn";
import { ActivityTracker } from "./reaper";
import { WorkspaceService } from "./service";
import { HttpWorkerClient, type WorkerApi } from "./worker-client";

let worker: WorkerApi | undefined;
let service: WorkspaceService | undefined;
let activity: ActivityTracker | undefined;
let burn: BurnService | undefined;
let vaultInstance: Vault | undefined;
let recapInstance: RecapService | undefined;
let pushInstance: PushService | undefined;

let approvalsInstance: ApprovalService | undefined;
export function approvalService(): ApprovalService {
  approvalsInstance ??= new ApprovalService(getDb(), pushService());
  return approvalsInstance;
}

export function pushService(): PushService {
  pushInstance ??= new PushService(getDb(), senderFromEnv());
  return pushInstance;
}

export function recapService(): RecapService {
  recapInstance ??= new RecapService(getDb(), () => masterKeyFrom(process.env.VAULT_MASTER_KEY));
  return recapInstance;
}

export function vault(): Vault {
  vaultInstance ??= new Vault(getDb(), () => masterKeyFrom(process.env.VAULT_MASTER_KEY));
  return vaultInstance;
}

export function workerClient(): WorkerApi {
  worker ??= new HttpWorkerClient(
    process.env.WORKER_URL ?? "http://worker:4000",
    process.env.WORKER_TOKEN ?? "",
  );
  return worker;
}
export function workspaceService(): WorkspaceService {
  service ??= new WorkspaceService(
    getDb(),
    workerClient(),
    undefined,
    (userId) => getOrCreateHomeKey(getDb(), masterKeyFrom(process.env.VAULT_MASTER_KEY), userId),
    (userId) => vault().reveal(userId),
    async (userId, w) => {
      // Recap: collect now (the container is about to go), summarise in the background.
      if (!(await recapService().enabled(userId))) return;
      const { text } = await workerClient().collect(w.id);
      void (async () => {
        const ai = await aiFor(userId).catch(() => null);
        if (!ai) return;
        const secrets = Object.values(await vault().reveal(userId));
        const recap = await recapService().write(
          ai,
          userId,
          { id: w.id, name: w.name },
          text,
          secrets,
        );
        if (recap)
          await pushService().notify(userId, "recap", {
            title: `Recap ready: ${w.name}`,
            body: "What you did and what to do next.",
            url: "/dashboard",
            tag: `recap-${w.id}`,
          });
      })().catch((err: Error) =>
        console.error(`[pocketdesk] recap for ${w.id} failed:`, err.message),
      );
    },
  );
  service.onSetupFinished = (w, state) =>
    pushService().notify(w.ownerId, "build", {
      title: state === "done" ? `${w.name} is ready` : `${w.name}: setup failed`,
      body:
        state === "done"
          ? "Setup finished. Open it to start working."
          : "Open it to see the log, or ask Claude for a fix.",
      url: "/dashboard",
      tag: `build-${w.id}`,
    });
  return service;
}
export function activityTracker(): ActivityTracker {
  activity ??= new ActivityTracker(getDb());
  return activity;
}

export function burnService(): BurnService {
  burn ??= new BurnService(
    getDb(),
    workerClient(),
    workspaceService(),
    process.env.AUTH_SECRET ?? "",
    undefined,
    vault(),
    recapService(),
  );
  return burn;
}

/** Claude for this user: their own ANTHROPIC_API_KEY secret, else the server's, else off. */
export async function aiFor(userId: string): Promise<import("../ai/claude").StructuredAI> {
  const { ClaudeStructured, anthropicTransport, resolveAnthropicKey } =
    await import("../ai/claude");
  const { ServiceError } = await import("./service");
  const key = resolveAnthropicKey(await vault().reveal(userId));
  if (!key) {
    throw new ServiceError(
      "invalid",
      "AI features are off: add an ANTHROPIC_API_KEY secret, or ask the server owner to set one",
    );
  }
  return new ClaudeStructured(anthropicTransport(key));
}
