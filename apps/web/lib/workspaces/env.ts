import { getOrCreateHomeKey } from "../crypto/home-key";
import { masterKeyFrom } from "../crypto/wrap";
import { getDb } from "../db/client";
import { BurnService } from "../wipe/burn";
import { ActivityTracker } from "./reaper";
import { WorkspaceService } from "./service";
import { HttpWorkerClient, type WorkerApi } from "./worker-client";

let worker: WorkerApi | undefined;
let service: WorkspaceService | undefined;
let activity: ActivityTracker | undefined;
let burn: BurnService | undefined;

export function workerClient(): WorkerApi {
  worker ??= new HttpWorkerClient(
    process.env.WORKER_URL ?? "http://worker:4000",
    process.env.WORKER_TOKEN ?? "",
  );
  return worker;
}
export function workspaceService(): WorkspaceService {
  service ??= new WorkspaceService(getDb(), workerClient(), undefined, (userId) =>
    getOrCreateHomeKey(getDb(), masterKeyFrom(process.env.VAULT_MASTER_KEY), userId),
  );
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
  );
  return burn;
}
