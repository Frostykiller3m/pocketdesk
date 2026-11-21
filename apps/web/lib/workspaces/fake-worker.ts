import {
  BuildFailed,
  type BurnReport,
  type RuntimeState,
  type SetupState,
  type StartBody,
  type TemplateInfo,
  type ExecBody,
  type FilesOps,
  type SnapshotBody,
  type WorkerApi,
  WorkerError,
} from "./worker-client";

/** In-memory worker for tests. */
export class FakeWorker implements WorkerApi {
  running = new Set<string>();
  calls: string[] = [];
  failStart = false;
  failStop = false;
  async templates(): Promise<TemplateInfo[]> {
    return [
      {
        name: "python-ds",
        title: "Python data science",
        description: "d",
        kind: "code",
        uiPort: 8080,
        limits: { cpus: 2, memoryMb: 4096, diskGb: 10 },
      },
    ];
  }
  bodies: StartBody[] = [];
  async start(id: string, body: StartBody) {
    this.calls.push(`start:${id}`);
    this.bodies.push(body);
    if (this.failStart) throw new Error("docker exploded at /var/lib/secret");
    this.running.add(id);
    return {
      workspaceId: id,
      containerId: `c-${id}`,
      runtime: "runc" as const,
      upstream: `pd-ws-${id}:8080`,
    };
  }
  /** Files per workspace (path relative to home -> content), for MCP tool tests. */
  fs = new Map<string, Map<string, string>>();
  async files<O extends keyof FilesOps>(
    id: string,
    op: O,
    body: FilesOps[O]["in"],
  ): Promise<FilesOps[O]["out"]> {
    this.calls.push(`files:${op}:${id}`);
    if (!this.running.has(id)) throw new WorkerError("not running", 409);
    const files = this.fs.get(id) ?? new Map<string, string>();
    this.fs.set(id, files);
    const norm = (p: string) => {
      const parts: string[] = [];
      for (const seg of p.replace(/^\/home\/pocketdesk\/?/, "").split("/")) {
        if (seg === "" || seg === ".") continue;
        if (seg === "..") {
          if (!parts.pop()) throw new WorkerError("escape", 403);
        } else parts.push(seg);
      }
      if (p.startsWith("/") && !p.startsWith("/home/pocketdesk"))
        throw new WorkerError("escape", 403);
      return parts.join("/");
    };
    const b = body as { path: string; query?: string; contentBase64?: string; maxBytes?: number };
    const path = norm(b.path);
    if (op === "read") {
      const c = files.get(path);
      if (c === undefined) throw new WorkerError("not found", 404);
      const max = b.maxBytes ?? 256 * 1024;
      return {
        path,
        size: c.length,
        truncated: c.length > max,
        binary: c.includes("\0"),
        content: c.slice(0, max),
      } as FilesOps[O]["out"];
    }
    if (op === "list") {
      const prefix = path ? `${path}/` : "";
      const names = new Map<string, "file" | "dir">();
      for (const f of files.keys())
        if (f.startsWith(prefix)) {
          const rest = f.slice(prefix.length).split("/");
          names.set(rest[0]!, rest.length > 1 ? "dir" : "file");
        }
      return {
        path: path || ".",
        entries: [...names].map(([name, type]) => ({
          name,
          type,
          size: 0,
          modified: new Date(0).toISOString(),
        })),
        truncated: false,
      } as FilesOps[O]["out"];
    }
    if (op === "search") {
      const matches = [...files].flatMap(([file, c]) =>
        c
          .split("\n")
          .flatMap((text, i) =>
            text.includes(b.query ?? "") ? [{ file, line: i + 1, text }] : [],
          ),
      );
      return { query: b.query, path: path || ".", matches, truncated: false } as FilesOps[O]["out"];
    }
    const content = Buffer.from(b.contentBase64 ?? "", "base64").toString();
    files.set(path, content);
    return { path, bytes: content.length } as FilesOps[O]["out"];
  }

  execs: { id: string; body: ExecBody }[] = [];
  onExec: (body: ExecBody) => { exitCode?: number; stdout?: string; stderr?: string } = () => ({});
  async exec(id: string, body: ExecBody) {
    this.calls.push(`exec:${id}`);
    if (!this.running.has(id)) throw new WorkerError("not running", 409);
    if ((body.cwd ?? ".").includes("..")) throw new WorkerError("escape", 403);
    this.execs.push({ id, body });
    const r = this.onExec(body);
    return {
      exitCode: r.exitCode ?? 0,
      stdout: r.stdout ?? "",
      stderr: r.stderr ?? "",
      truncated: false,
      timedOut: false,
    };
  }
  snaps = new Map<string, Map<string, Map<string, string>>>();
  async snapshots(id: string, body: SnapshotBody) {
    this.calls.push(`snapshot:${body.op}:${id}`);
    if (!this.running.has(id)) throw new WorkerError("not running", 409);
    const mine = this.snaps.get(id) ?? new Map<string, Map<string, string>>();
    this.snaps.set(id, mine);
    if (body.op === "list")
      return {
        snapshots: [...mine.keys()].map((name) => ({
          name,
          bytes: 1,
          createdAt: new Date(0).toISOString(),
        })),
      };
    if (body.op === "create") {
      mine.set(body.name!, new Map(this.fs.get(id) ?? []));
      return { name: body.name, bytes: 1 };
    }
    const snap = mine.get(body.name!);
    if (!snap) throw new WorkerError("not found", 404);
    this.fs.set(id, new Map(snap));
    return { restored: body.name };
  }

  async stop(id: string) {
    this.calls.push(`stop:${id}`);
    if (this.failStop) throw new Error("stop failed");
    this.running.delete(id);
  }
  failBurn = false;
  onBurn?: (ownerId: string) => Promise<void>;
  async burnHome(ownerId: string, fullPasses: number): Promise<BurnReport> {
    this.calls.push(`burnHome:${ownerId}:${fullPasses}`);
    await this.onBurn?.(ownerId);
    if (this.failBurn) throw new Error("burn failed");
    return {
      storage: "luks",
      existed: true,
      keySlotsErased: 1,
      headerBytesOverwritten: 16 * 1024 * 1024,
      fullPasses,
      bytesOverwritten: 16 * 1024 * 1024,
      deleted: true,
      backupSnapshotsDeleted: 0,
      method: "cryptsetup luksErase (all key slots) + 16 MiB random header overwrite + delete",
    };
  }
  failBuild = false;
  setups = new Map<string, SetupState>();
  setupBodies: { id: string; commands: string[] }[] = [];
  async buildImage(template: string, aptPackages: string[]) {
    this.calls.push(`build:${template}:${aptPackages.join(",")}`);
    if (this.failBuild) throw new BuildFailed(["E: Unable to locate package nope"]);
    return aptPackages.length
      ? {
          image: `pocketdesk-build/${template}:0123456789abcdef`,
          cached: false,
          log: ["Setting up x"],
        }
      : { image: null, cached: true, log: [] };
  }
  async startSetup(id: string, body: { commands: string[] }) {
    this.calls.push(`setup:${id}`);
    this.setupBodies.push({ id, commands: body.commands });
    this.setups.set(id, { state: "running", lines: ["$ git clone"], exitCode: null });
  }
  collectText = "## shell history\npytest -q\n";
  async collect(id: string) {
    this.calls.push(`collect:${id}`);
    return { text: this.collectText };
  }
  async getSetup(id: string): Promise<SetupState> {
    return this.setups.get(id) ?? { state: "idle", lines: [], exitCode: null };
  }
  async status(id: string): Promise<RuntimeState> {
    return this.running.has(id) ? "running" : "missing";
  }
}
