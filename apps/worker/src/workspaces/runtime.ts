import Docker from "dockerode";
import { LABELS, names, type ContainerSpec } from "./spec.js";

export type RuntimeState = "running" | "stopped" | "missing";

export interface ExecCaptureOptions {
  input?: Buffer;
  maxBytes: number;
  timeoutS: number;
  cwd?: string;
  env?: string[];
}
export interface ExecCaptureResult {
  exitCode: number;
  stdout: Buffer;
  stderr: Buffer;
  truncated: boolean;
  timedOut: boolean;
}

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
  /** Like exec, but streams output lines (stdout + stderr) to onLine. */
  execStream(
    workspaceId: string,
    cmd: string[],
    input: Buffer | undefined,
    onLine: (line: string) => void,
  ): Promise<number>;
  /**
   * Run a command as the workspace user and capture stdout/stderr separately, each capped at
   * maxBytes. The command is wrapped in `timeout -s KILL` so a runaway process dies.
   */
  execCapture(
    workspaceId: string,
    cmd: string[],
    opts: ExecCaptureOptions,
  ): Promise<ExecCaptureResult>;
  imageExists(tag: string): Promise<boolean>;
  /**
   * Run `cmd` once in a throwaway, fully locked-down container (no network, read-only, uid 1000)
   * to pull the image's layers into the page cache (and warm gVisor). Returns milliseconds.
   */
  warm(image: string, cmd: string[], useGvisor: boolean): Promise<number>;
  /** Build an image from a Dockerfile string. Streams build output lines. */
  buildImage(tag: string, dockerfile: string, onLine: (line: string) => void): Promise<void>;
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

  async execStream(
    workspaceId: string,
    cmd: string[],
    input: Buffer | undefined,
    onLine: (line: string) => void,
  ): Promise<number> {
    const container = this.docker.getContainer(names.container(workspaceId));
    const e = await container.exec({
      Cmd: cmd,
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
    });
    const stream = await e.start({ hijack: true, stdin: true });
    let buf = Buffer.alloc(0);
    let partial = "";
    const emit = (text: string) => {
      partial += text;
      const parts = partial.split("\n");
      partial = parts.pop() ?? "";
      for (const p of parts) onLine(p.replace(/\r$/, ""));
    };
    await new Promise<void>((resolve, reject) => {
      stream.on("data", (chunk: Buffer) => {
        // Docker multiplexed stream: 8-byte header [type,0,0,0,len(4)] then payload.
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 8) {
          const len = buf.readUInt32BE(4);
          if (buf.length < 8 + len) break;
          emit(buf.subarray(8, 8 + len).toString("utf8"));
          buf = buf.subarray(8 + len);
        }
      });
      stream.on("end", () => resolve());
      stream.on("error", reject);
      stream.write(input ?? Buffer.alloc(0));
      // half-close stdin so `sh -s` sees EOF
      (stream as unknown as { end: () => void }).end();
    });
    if (partial) onLine(partial);
    for (let i = 0; i < 100; i++) {
      const info = await e.inspect();
      if (!info.Running) return info.ExitCode ?? 1;
      await new Promise((r) => setTimeout(r, 50));
    }
    return 1;
  }

  async execCapture(
    workspaceId: string,
    cmd: string[],
    opts: ExecCaptureOptions,
  ): Promise<ExecCaptureResult> {
    const container = this.docker.getContainer(names.container(workspaceId));
    const e = await container.exec({
      Cmd: ["timeout", "-s", "KILL", String(Math.max(1, Math.round(opts.timeoutS))), ...cmd],
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      ...(opts.cwd ? { WorkingDir: opts.cwd } : {}),
      ...(opts.env ? { Env: opts.env } : {}),
    });
    const stream = await e.start({ hijack: true, stdin: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outLen = 0;
    let errLen = 0;
    let truncated = false;
    let buf = Buffer.alloc(0);
    await new Promise<void>((resolve, reject) => {
      // Hard stop slightly after the in-container timeout, in case the stream hangs.
      const guard = setTimeout(
        () => {
          stream.destroy();
          resolve();
        },
        (opts.timeoutS + 5) * 1000,
      );
      stream.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 8) {
          const len = buf.readUInt32BE(4);
          if (buf.length < 8 + len) break;
          const payload = buf.subarray(8, 8 + len);
          if (buf[0] === 2) {
            const room = opts.maxBytes - errLen;
            if (room > 0) err.push(payload.subarray(0, room));
            if (payload.length > room) truncated = true;
            errLen += Math.min(payload.length, Math.max(room, 0));
          } else {
            const room = opts.maxBytes - outLen;
            if (room > 0) out.push(payload.subarray(0, room));
            if (payload.length > room) truncated = true;
            outLen += Math.min(payload.length, Math.max(room, 0));
          }
          buf = buf.subarray(8 + len);
        }
      });
      stream.on("end", () => {
        clearTimeout(guard);
        resolve();
      });
      stream.on("error", (e2) => {
        clearTimeout(guard);
        reject(e2);
      });
      stream.write(opts.input ?? Buffer.alloc(0));
      (stream as unknown as { end: () => void }).end();
    });
    let exitCode = 1;
    for (let i = 0; i < 100; i++) {
      const info = await e.inspect();
      if (!info.Running) {
        exitCode = info.ExitCode ?? 1;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return {
      exitCode,
      stdout: Buffer.concat(out),
      stderr: Buffer.concat(err),
      truncated,
      timedOut: exitCode === 137 || exitCode === 124,
    };
  }

  async warm(image: string, cmd: string[], useGvisor: boolean): Promise<number> {
    const t0 = Date.now();
    const c = await this.docker.createContainer({
      Image: image,
      Cmd: cmd,
      User: "1000:1000",
      Labels: { "dev.pocketdesk.warm": "true" },
      HostConfig: {
        NetworkMode: "none",
        ReadonlyRootfs: true,
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges:true"],
        Memory: 256 * 1024 * 1024,
        PidsLimit: 64,
        ...(useGvisor ? { Runtime: "runsc" } : {}),
      },
    });
    try {
      await c.start();
      await c.wait();
    } finally {
      await c.remove({ force: true }).catch(() => undefined);
    }
    return Date.now() - t0;
  }

  async imageExists(tag: string): Promise<boolean> {
    try {
      await this.docker.getImage(tag).inspect();
      return true;
    } catch (err) {
      if (isNotFound(err)) return false;
      throw err;
    }
  }

  async buildImage(tag: string, dockerfile: string, onLine: (line: string) => void): Promise<void> {
    const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "pd-build-"));
    try {
      await writeFile(join(dir, "Dockerfile"), dockerfile);
      const stream = await this.docker.buildImage(
        { context: dir, src: ["Dockerfile"] },
        { t: tag, rm: true, forcerm: true },
      );
      await new Promise<void>((resolve, reject) => {
        this.docker.modem.followProgress(
          stream,
          (err: Error | null, out: { error?: string }[]) => {
            const failed = err ?? out.find((o) => o.error);
            if (failed)
              reject(new Error(err ? err.message : String((failed as { error?: string }).error)));
            else resolve();
          },
          (ev: { stream?: string; error?: string }) => {
            const text = ev.stream ?? ev.error;
            if (text) for (const l of text.split("\n")) if (l.trim()) onLine(l);
          },
        );
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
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
