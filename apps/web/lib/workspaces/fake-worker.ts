import {
  BuildFailed,
  type BurnReport,
  type RuntimeState,
  type SetupState,
  type StartBody,
  type TemplateInfo,
  type WorkerApi,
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
