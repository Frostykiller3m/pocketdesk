import Docker from "dockerode";
import { LABELS, names, type ContainerSpec } from "./spec.js";

export type RuntimeState = "running" | "stopped" | "missing";

/** The small slice of Docker the worker uses. A fake implements it in unit tests. */
export interface ContainerRuntime {
  hasGvisor(): Promise<boolean>;
  ensureNetwork(workspaceId: string): Promise<void>;
  removeNetwork(workspaceId: string): Promise<void>;
  ensureVolume(name: string, ownerId: string): Promise<void>;
  /** Remove a named volume. Returns false if it didn't exist. */
  removeVolume(name: string): Promise<boolean>;
  /** Attach another container (the Caddy edge) to the workspace network so it can proxy to it. */
  connect(workspaceId: string, container: string): Promise<void>;
  disconnect(workspaceId: string, container: string): Promise<void>;
  /** Create (if needed) and start the container. Returns the container id. */
  run(spec: ContainerSpec): Promise<string>;
  /** Stop and remove the container. Idempotent. */
  stopAndRemove(workspaceId: string, timeoutS: number): Promise<void>;
  state(workspaceId: string): Promise<RuntimeState>;
  /** Run a command in the workspace (as its user), feeding `input` on stdin. Returns the exit code. */
  exec(workspaceId: string, cmd: string[], input?: Buffer): Promise<number>;
  /** Owner label of the workspace's container, or null if there is none. */
  ownerOf(workspaceId: string): Promise<string | null>;
  /** How many running workspace containers this owner has. */
  countRunning(ownerId: string): Promise<number>;
}

function isNotFound(err: unknown): boolean {
  return (
    typeof err === "object" && err !== null && (err as { statusCode?: number }).statusCode === 404
  );
}
function isNotModified(err: unknown): boolean {
  return (
    typeof err === "object" && err !== null && (err as { statusCode?: number }).statusCode === 304
  );
}

export class DockerRuntime implements ContainerRuntime {
  constructor(private readonly docker: Docker = new Docker()) {}

  async hasGvisor(): Promise<boolean> {
    const info = (await this.docker.info()) as { Runtimes?: Record<string, unknown> };
    return Boolean(info.Runtimes && "runsc" in info.Runtimes);
  }

  async ensureNetwork(workspaceId: string): Promise<void> {
    const name = names.network(workspaceId);
    try {
      await this.docker.getNetwork(name).inspect();
    } catch (err) {
      if (!isNotFound(err)) throw err;
      await this.docker.createNetwork({
        Name: name,
        Driver: "bridge",
        // One workspace per network; only the Caddy edge joins it. The "pdw" bridge name is what
        // the host firewall matches to block host, metadata and private-network access.
        Options: { "com.docker.network.bridge.name": names.bridge(workspaceId) },
        Labels: { [LABELS.managed]: "true", [LABELS.workspace]: workspaceId },
      });
    }
  }

  async removeNetwork(workspaceId: string): Promise<void> {
    try {
      await this.docker.getNetwork(names.network(workspaceId)).remove();
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }

  async ensureVolume(name: string, ownerId: string): Promise<void> {
    try {
      await this.docker.getVolume(name).inspect();
    } catch (err) {
      if (!isNotFound(err)) throw err;
      await this.docker.createVolume({
        Name: name,
        Labels: { [LABELS.managed]: "true", [LABELS.owner]: ownerId },
      });
    }
  }

  async removeVolume(name: string): Promise<boolean> {
    try {
      await this.docker.getVolume(name).remove({ force: true });
      return true;
    } catch (err) {
      if (isNotFound(err)) return false;
      throw err;
    }
  }

  async connect(workspaceId: string, container: string): Promise<void> {
    try {
      await this.docker.getNetwork(names.network(workspaceId)).connect({ Container: container });
    } catch (err) {
      // 403 = already connected
      if ((err as { statusCode?: number }).statusCode !== 403) throw err;
    }
  }

  async disconnect(workspaceId: string, container: string): Promise<void> {
    try {
      await this.docker
        .getNetwork(names.network(workspaceId))
        .disconnect({ Container: container, Force: true });
    } catch (err) {
      if (!isNotFound(err) && (err as { statusCode?: number }).statusCode !== 403) throw err;
    }
  }

  async run(spec: ContainerSpec): Promise<string> {
    const existing = this.docker.getContainer(spec.name);
    let id: string;
    try {
      id = (await existing.inspect()).Id;
    } catch (err) {
      if (!isNotFound(err)) throw err;
      const { name, ...options } = spec;
      id = (await this.docker.createContainer({ name, ...options })).id;
    }
    try {
      await this.docker.getContainer(id).start();
    } catch (err) {
      if (!isNotModified(err)) throw err; // 304 = already running
    }
    return id;
  }

  async stopAndRemove(workspaceId: string, timeoutS: number): Promise<void> {
    const c = this.docker.getContainer(names.container(workspaceId));
    try {
      await c.stop({ t: timeoutS });
    } catch (err) {
      if (!isNotFound(err) && !isNotModified(err)) throw err;
    }
    try {
      await c.remove({ force: true, v: false }); // keep the named home volume
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }

  async exec(workspaceId: string, cmd: string[], input?: Buffer): Promise<number> {
    const container = this.docker.getContainer(names.container(workspaceId));
    const e = await container.exec({
      Cmd: cmd,
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
    });
    const stream = await e.start({ hijack: true, stdin: true });
    await new Promise<void>((resolve, reject) => {
      stream.on("end", () => resolve());
      stream.on("error", reject);
      stream.resume();
      stream.end(input ?? Buffer.alloc(0));
    });
    for (let i = 0; i < 50; i++) {
      const info = await e.inspect();
      if (!info.Running) return info.ExitCode ?? 1;
      await new Promise((r) => setTimeout(r, 50));
    }
    return 1;
  }

  async ownerOf(workspaceId: string): Promise<string | null> {
    try {
      const info = await this.docker.getContainer(names.container(workspaceId)).inspect();
      return info.Config.Labels?.[LABELS.owner] ?? null;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async countRunning(ownerId: string): Promise<number> {
    const list = await this.docker.listContainers({
      filters: {
        label: [`${LABELS.managed}=true`, `${LABELS.owner}=${ownerId}`],
        status: ["running"],
      },
    });
    return list.length;
  }

  async state(workspaceId: string): Promise<RuntimeState> {
    try {
      const info = await this.docker.getContainer(names.container(workspaceId)).inspect();
      return info.State.Running ? "running" : "stopped";
    } catch (err) {
      if (isNotFound(err)) return "missing";
      throw err;
    }
  }
}
