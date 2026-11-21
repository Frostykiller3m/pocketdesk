import { z } from "zod";

export const TemplateInfo = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string(),
  kind: z.enum(["code", "desktop"]),
  uiPort: z.number().int(),
  limits: z.object({ cpus: z.number(), memoryMb: z.number(), diskGb: z.number() }),
});
export type TemplateInfo = z.infer<typeof TemplateInfo>;

export interface StartBody {
  ownerId: string;
  template: string;
  /** base64 home key (LUKS passphrase); sent only on start, over the internal network */
  homeKey?: string;
  /** vault secrets; written into the workspace's RAM-only /run/pocketdesk by the worker */
  secrets?: Record<string, string>;
  /** image built by the worker for this template + approved system packages */
  image?: string;
  /** started from a Lab-mode session */
  lab?: boolean;
}

const StartResult = z.object({
  workspaceId: z.string(),
  containerId: z.string(),
  runtime: z.enum(["runsc", "runc"]),
  upstream: z.string(),
  homeStorage: z.enum(["volume", "luks"]).optional(),
});
export type StartResult = z.infer<typeof StartResult>;

const StatusResult = z.object({
  workspaceId: z.string(),
  state: z.enum(["running", "stopped", "missing"]),
});
export type RuntimeState = z.infer<typeof StatusResult>["state"];

export const BurnReport = z.object({
  storage: z.enum(["volume", "luks"]),
  existed: z.boolean(),
  keySlotsErased: z.number().int(),
  headerBytesOverwritten: z.number().int(),
  fullPasses: z.number().int(),
  bytesOverwritten: z.number().int(),
  deleted: z.boolean(),
  backupSnapshotsDeleted: z.number().int().default(0),
  method: z.string(),
});
export type BurnReport = z.infer<typeof BurnReport>;

/** What the web app needs from the worker. A fake implements it in tests. */
export interface WorkerApi {
  templates(): Promise<TemplateInfo[]>;
  start(workspaceId: string, body: StartBody): Promise<StartResult>;
  /** Run a shell command for an agent (cwd confined to home, capped, as uid 1000). */
  exec(workspaceId: string, body: ExecBody): Promise<ExecResult>;
  /** Snapshots stored inside the (encrypted) home. */
  snapshots(workspaceId: string, body: SnapshotBody): Promise<unknown>;
  /** Confined file operations inside a running workspace (MCP tools). */
  files<O extends keyof FilesOps>(
    workspaceId: string,
    op: O,
    body: FilesOps[O]["in"],
  ): Promise<FilesOps[O]["out"]>;
  stop(workspaceId: string): Promise<void>;
  status(workspaceId: string): Promise<RuntimeState>;
  burnHome(ownerId: string, fullPasses: number): Promise<BurnReport>;
  /** Build (or reuse) template + system packages. Throws BuildFailed with the log on failure. */
  buildImage(
    template: string,
    aptPackages: string[],
  ): Promise<{ image: string | null; cached: boolean; log: string[] }>;
  startSetup(
    workspaceId: string,
    body: { repoUrl: string; sha: string; dir: string; commands: string[] },
  ): Promise<void>;
  getSetup(workspaceId: string): Promise<SetupState>;
  /** Read-only session activity for the recap (capped at 20 KB by the worker). */
  collect(workspaceId: string): Promise<{ text: string }>;
}

export const SetupState = z.object({
  state: z.enum(["idle", "running", "done", "failed"]),
  lines: z.array(z.string()),
  exitCode: z.number().int().nullable(),
});
export type SetupState = z.infer<typeof SetupState>;

export class BuildFailed extends Error {
  constructor(readonly log: string[]) {
    super("image build failed");
  }
}

export interface ExecBody {
  ownerId: string;
  command: string;
  cwd?: string;
  timeoutS?: number;
  maxBytes?: number;
}
export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
}
export interface SnapshotBody {
  ownerId: string;
  op: "create" | "list" | "restore";
  name?: string;
  keep?: number;
}
export interface SnapshotInfo {
  name: string;
  bytes: number;
  createdAt: string;
}

export interface FilesOps {
  read: {
    in: { ownerId: string; path: string; maxBytes?: number };
    out: {
      path: string;
      size: number;
      truncated: boolean;
      binary: boolean;
      content: string | null;
    };
  };
  list: {
    in: { ownerId: string; path: string; limit?: number };
    out: {
      path: string;
      entries: {
        name: string;
        type: "file" | "dir" | "link" | "other";
        size: number;
        modified: string;
      }[];
      truncated: boolean;
    };
  };
  search: {
    in: { ownerId: string; path: string; query: string; glob?: string; limit?: number };
    out: {
      query: string;
      path: string;
      matches: { file: string; line: number; text: string }[];
      truncated: boolean;
    };
  };
  write: {
    in: { ownerId: string; path: string; contentBase64: string };
    out: { path: string; bytes: number };
  };
}

export class WorkerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export class HttpWorkerClient implements WorkerApi {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly timeoutMs = 60_000,
  ) {}

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(new URL(path, this.baseUrl), {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) throw new WorkerError(`worker ${method} ${path} -> ${res.status}`, res.status);
    return res.status === 204 ? undefined : res.json();
  }

  async templates() {
    const data = (await this.call("GET", "/v1/templates")) as { templates: unknown };
    return z.array(TemplateInfo).parse(data.templates);
  }
  async start(workspaceId: string, body: StartBody) {
    return StartResult.parse(await this.call("POST", `/v1/workspaces/${workspaceId}/start`, body));
  }
  async stop(workspaceId: string) {
    await this.call("POST", `/v1/workspaces/${workspaceId}/stop`);
  }
  async exec(workspaceId: string, body: ExecBody) {
    const res = await fetch(new URL(`/v1/workspaces/${workspaceId}/exec`, this.baseUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(((body.timeoutS ?? 60) + 30) * 1000),
      cache: "no-store",
    });
    if (!res.ok) throw new WorkerError(`worker exec -> ${res.status}`, res.status);
    return (await res.json()) as ExecResult;
  }
  async snapshots(workspaceId: string, body: SnapshotBody) {
    const res = await fetch(new URL(`/v1/workspaces/${workspaceId}/snapshots`, this.baseUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10 * 60_000),
      cache: "no-store",
    });
    if (!res.ok) throw new WorkerError(`worker snapshots -> ${res.status}`, res.status);
    return (await res.json()) as unknown;
  }
  async files<O extends keyof FilesOps>(workspaceId: string, op: O, body: FilesOps[O]["in"]) {
    return (await this.call(
      "POST",
      `/v1/workspaces/${workspaceId}/files/${op}`,
      body,
    )) as FilesOps[O]["out"];
  }
  async burnHome(ownerId: string, fullPasses: number) {
    return BurnReport.parse(await this.call("POST", `/v1/homes/${ownerId}/burn`, { fullPasses }));
  }
  async buildImage(template: string, aptPackages: string[]) {
    const res = await fetch(new URL("/v1/images/build", this.baseUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify({ template, aptPackages }),
      signal: AbortSignal.timeout(15 * 60_000),
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as {
      image?: string | null;
      cached?: boolean;
      log?: string[];
    };
    if (res.status === 422) throw new BuildFailed(data.log ?? []);
    if (!res.ok) throw new WorkerError(`worker build -> ${res.status}`, res.status);
    return { image: data.image ?? null, cached: Boolean(data.cached), log: data.log ?? [] };
  }
  async startSetup(
    workspaceId: string,
    body: { repoUrl: string; sha: string; dir: string; commands: string[] },
  ) {
    await this.call("POST", `/v1/workspaces/${workspaceId}/setup`, body);
  }
  async collect(workspaceId: string) {
    const d = (await this.call("POST", `/v1/workspaces/${workspaceId}/collect`)) as {
      text?: string;
    };
    return { text: typeof d.text === "string" ? d.text : "" };
  }
  async getSetup(workspaceId: string) {
    return SetupState.parse(await this.call("GET", `/v1/workspaces/${workspaceId}/setup`));
  }
  async status(workspaceId: string) {
    return StatusResult.parse(await this.call("GET", `/v1/workspaces/${workspaceId}`)).state;
  }
}
