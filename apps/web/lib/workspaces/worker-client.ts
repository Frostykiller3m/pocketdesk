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
  stop(workspaceId: string): Promise<void>;
  status(workspaceId: string): Promise<RuntimeState>;
  burnHome(ownerId: string, fullPasses: number): Promise<BurnReport>;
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
  async burnHome(ownerId: string, fullPasses: number) {
    return BurnReport.parse(await this.call("POST", `/v1/homes/${ownerId}/burn`, { fullPasses }));
  }
  async status(workspaceId: string) {
    return StatusResult.parse(await this.call("GET", `/v1/workspaces/${workspaceId}`)).state;
  }
}
