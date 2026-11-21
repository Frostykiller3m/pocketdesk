import type { ContainerRuntime, RuntimeState } from "./runtime.js";
import { buildContainerSpec, names, type RuntimeOptions, type WorkspaceRequest } from "./spec.js";

export interface StartResult {
  workspaceId: string;
  containerId: string;
  runtime: "runsc" | "runc";
  /** Hostname:port Caddy proxies /ws/<id>/ to (M1-T3). */
  upstream: string;
}

/** Orchestrates one workspace's lifecycle. Serialises operations per workspace. */
export class WorkspaceService {
  private readonly locks = new Map<string, Promise<unknown>>();
  private gvisor: boolean | undefined;

  constructor(
    private readonly runtime: ContainerRuntime,
    private readonly opts: Omit<RuntimeOptions, "runtime"> & { stopTimeoutS?: number } = {},
  ) {}

  private async withLock<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(workspaceId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.locks.set(workspaceId, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(workspaceId) === next) this.locks.delete(workspaceId);
    }
  }

  private async pickRuntime(): Promise<"runsc" | "runc"> {
    this.gvisor ??= await this.runtime.hasGvisor();
    return this.gvisor ? "runsc" : "runc";
  }

  start(req: WorkspaceRequest): Promise<StartResult> {
    return this.withLock(req.workspaceId, async () => {
      const runtime = await this.pickRuntime();
      const spec = buildContainerSpec(req, { ...this.opts, runtime });
      await this.runtime.ensureNetwork(req.workspaceId);
      await this.runtime.ensureVolume(names.homeVolume(req.ownerId), req.ownerId);
      const containerId = await this.runtime.run(spec);
      return {
        workspaceId: req.workspaceId,
        containerId,
        runtime,
        upstream: `${names.container(req.workspaceId)}:${req.template.uiPort}`,
      };
    });
  }

  stop(workspaceId: string): Promise<void> {
    return this.withLock(workspaceId, async () => {
      await this.runtime.stopAndRemove(workspaceId, this.opts.stopTimeoutS ?? 10);
      await this.runtime.removeNetwork(workspaceId);
    });
  }

  status(workspaceId: string): Promise<RuntimeState> {
    return this.runtime.state(workspaceId);
  }
}
