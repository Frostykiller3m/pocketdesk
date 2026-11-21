import { getDb } from "../db/client";
import { ActivityTracker } from "./reaper";
import { WorkspaceService } from "./service";
import { HttpWorkerClient, type WorkerApi } from "./worker-client";

let worker: WorkerApi | undefined;
let service: WorkspaceService | undefined;
let activity: ActivityTracker | undefined;

export function workerClient(): WorkerApi {
  worker ??= new HttpWorkerClient(
    process.env.WORKER_URL ?? "http://worker:4000",
    process.env.WORKER_TOKEN ?? "",
  );
  return worker;
}
export function workspaceService(): WorkspaceService {
  service ??= new WorkspaceService(getDb(), workerClient());
  return service;
}
export function activityTracker(): ActivityTracker {
  activity ??= new ActivityTracker(getDb());
  return activity;
}
