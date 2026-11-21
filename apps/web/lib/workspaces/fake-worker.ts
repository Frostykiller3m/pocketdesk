import type { RuntimeState, StartBody, TemplateInfo, WorkerApi } from "./worker-client";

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
  async status(id: string): Promise<RuntimeState> {
    return this.running.has(id) ? "running" : "missing";
  }
}
