import type { BurnReport, HomeStore } from "../storage/home-store.js";
import type { ScratchStore } from "../storage/scratch-store.js";
import type { ContainerRuntime, RuntimeState } from "./runtime.js";
import { writeSecrets } from "./secrets.js";
import { buildContainerSpec, names, type RuntimeOptions, type WorkspaceRequest } from "./spec.js";

export interface StartResult {
  workspaceId: string;
  containerId: string;
  runtime: "runsc" | "runc";
  /** Hostname:port Caddy proxies /ws/<id>/ to. */
  upstream: string;
  homeStorage: "volume" | "luks";
}

export interface StartRequest extends Omit<WorkspaceRequest, "home"> {
  /** The owner's home key (LUKS passphrase). Zeroed after use. Required for LUKS homes. */
  homeKey?: Buffer;
  /** Vault secrets, written into the running workspace's RAM-only /run/pocketdesk. */
  secrets?: Record<string, string>;
  /** Prebuilt image from ImageBuilder (template + approved system packages). */
  image?: string;
}

/** Orchestrates one workspace's lifecycle. Serialises operations per workspace and per owner. */
export class WorkspaceService {
  private readonly locks = new Map<string, Promise<unknown>>();
  private gvisor: boolean | undefined;

  constructor(
    private readonly runtime: ContainerRuntime,
    private readonly homes: HomeStore,
    private readonly opts: Omit<RuntimeOptions, "runtime"> & {
      stopTimeoutS?: number;
      /** Container name of the Caddy edge, joined to each workspace network. */
      edgeContainer?: string;
      /** Encrypted per-session scratch (LUKS hosts only). */
      scratch?: ScratchStore;
    } = {},
  ) {}

  private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.locks.set(key, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(key) === next) this.locks.delete(key);
    }
  }

  private async pickRuntime(): Promise<"runsc" | "runc"> {
    this.gvisor ??= await this.runtime.hasGvisor();
    return this.gvisor ? "runsc" : "runc";
  }

  start(req: StartRequest): Promise<StartResult> {
    // Lock order is always workspace, then owner (a home is opened/closed one operation at a time).
    return this.withLock(`ws:${req.workspaceId}`, () =>
      this.withLock(`owner:${req.ownerId}`, async () => {
        const runtime = await this.pickRuntime();
        const diskGb = req.limits?.diskGb ?? req.template.limits.diskGb;
        let home;
        try {
          home = await this.homes.acquire(req.ownerId, req.homeKey, diskGb);
        } finally {
          req.homeKey?.fill(0);
        }
        try {
          let scratch: string | undefined;
          if (req.template.scratchGb > 0) {
            if (!this.opts.scratch)
              throw new Error(
                "this template needs scratch space, which requires HOME_STORAGE=luks",
              );
            scratch = await this.opts.scratch.create(req.workspaceId, req.template.scratchGb);
          }
          const spec = buildContainerSpec({ ...req, home, scratch }, { ...this.opts, runtime });
          await this.runtime.ensureNetwork(req.workspaceId);
          const containerId = await this.runtime.run(spec);
          // Secrets go into the RAM-only /run/pocketdesk after start, never into the spec or env.
          await writeSecrets(
            (id, cmd, input) => this.runtime.exec(id, cmd, input),
            req.workspaceId,
            req.secrets ?? {},
          );
          if (this.opts.edgeContainer)
            await this.runtime.connect(req.workspaceId, this.opts.edgeContainer);
          return {
            workspaceId: req.workspaceId,
            containerId,
            runtime,
            upstream: `${names.container(req.workspaceId)}:${req.template.uiPort}`,
            homeStorage: this.homes.kind,
          };
        } catch (err) {
          await this.runtime.stopAndRemove(req.workspaceId, 1).catch(() => undefined);
          await this.opts.scratch?.destroy(req.workspaceId).catch(() => undefined);
          if ((await this.runtime.countRunning(req.ownerId).catch(() => 1)) === 0) {
            await this.homes.release(req.ownerId).catch(() => undefined);
          }
          throw err;
        }
      }),
    );
  }

  stop(workspaceId: string): Promise<void> {
    return this.withLock(`ws:${workspaceId}`, async () => {
      const ownerId = await this.runtime.ownerOf(workspaceId);
      const inner = async () => {
        await this.runtime.stopAndRemove(workspaceId, this.opts.stopTimeoutS ?? 10);
        if (this.opts.edgeContainer)
          await this.runtime.disconnect(workspaceId, this.opts.edgeContainer);
        await this.runtime.removeNetwork(workspaceId);
        await this.opts.scratch?.destroy(workspaceId);
        // Lock the home when the owner's last workspace stops.
        if (ownerId && (await this.runtime.countRunning(ownerId)) === 0)
          await this.homes.release(ownerId);
      };
      return ownerId ? this.withLock(`owner:${ownerId}`, inner) : inner();
    });
  }

  /**
   * Destroy an owner's home. Refuses while any of their workspaces runs (the web app stops them
   * first). Serialised with starts/stops of that owner.
   */
  burnHome(ownerId: string, fullPasses: number): Promise<BurnReport> {
    return this.withLock(`owner:${ownerId}`, async () => {
      if ((await this.runtime.countRunning(ownerId)) > 0) throw new BusyError();
      return this.homes.burn(ownerId, fullPasses);
    });
  }

  status(workspaceId: string): Promise<RuntimeState> {
    return this.runtime.state(workspaceId);
  }
}

export class BusyError extends Error {
  readonly statusCode = 409;
  constructor() {
    super("stop all of this owner's workspaces first");
  }
}
