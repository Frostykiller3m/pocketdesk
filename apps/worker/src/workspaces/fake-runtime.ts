import type { ContainerRuntime, RuntimeState } from "./runtime.js";
import type { ContainerSpec } from "./spec.js";

/** In-memory ContainerRuntime for unit tests. Records every call. */
export class FakeRuntime implements ContainerRuntime {
  calls: string[] = [];
  specs: ContainerSpec[] = [];
  networks = new Set<string>();
  volumes = new Set<string>();
  containers = new Map<string, RuntimeState>();
  constructor(private readonly gvisor = false) {}

  async hasGvisor() {
    this.calls.push("hasGvisor");
    return this.gvisor;
  }
  async ensureNetwork(id: string) {
    this.calls.push(`ensureNetwork:${id}`);
    this.networks.add(id);
  }
  async removeNetwork(id: string) {
    this.calls.push(`removeNetwork:${id}`);
    this.networks.delete(id);
  }
  async removeVolume(name: string) {
    this.calls.push(`removeVolume:${name}`);
    return this.volumes.delete(name);
  }
  async ensureVolume(name: string) {
    this.calls.push(`ensureVolume:${name}`);
    this.volumes.add(name);
  }
  connected = new Set<string>();
  async connect(id: string, container: string) {
    this.calls.push(`connect:${id}:${container}`);
    this.connected.add(`${id}:${container}`);
  }
  async disconnect(id: string, container: string) {
    this.calls.push(`disconnect:${id}:${container}`);
    this.connected.delete(`${id}:${container}`);
  }
  async run(spec: ContainerSpec) {
    this.calls.push(`run:${spec.name}`);
    this.specs.push(spec);
    const id = spec.Labels["dev.pocketdesk.workspace"];
    this.containers.set(id, "running");
    this.owners.set(id, spec.Labels["dev.pocketdesk.owner"]);
    return `cid-${id}`;
  }
  async stopAndRemove(id: string) {
    this.calls.push(`stop:${id}`);
    this.containers.delete(id);
  }
  owners = new Map<string, string>();
  execs: { id: string; cmd: string[]; input?: string }[] = [];
  execExit = 0;
  async exec(id: string, cmd: string[], input?: Buffer) {
    this.execs.push({ id, cmd, input: input?.toString() });
    return this.execExit;
  }
  images = new Set<string>();
  builds: { tag: string; dockerfile: string }[] = [];
  buildFails = false;
  captures: { id: string; cmd: string[]; input?: string; timeoutS: number }[] = [];
  /** Test hook: what execCapture returns for a command. */
  onCapture: (
    cmd: string[],
    input?: string,
  ) => {
    exitCode?: number;
    stdout?: string;
    stderr?: string;
    timedOut?: boolean;
  } = () => ({ exitCode: 0 });
  async execCapture(
    id: string,
    cmd: string[],
    opts: { input?: Buffer; maxBytes: number; timeoutS: number },
  ) {
    this.captures.push({ id, cmd, input: opts.input?.toString(), timeoutS: opts.timeoutS });
    const r = this.onCapture(cmd, opts.input?.toString());
    const stdout = Buffer.from(r.stdout ?? "");
    const stderr = Buffer.from(r.stderr ?? "");
    return {
      exitCode: r.exitCode ?? 0,
      stdout: stdout.subarray(0, opts.maxBytes),
      stderr: stderr.subarray(0, opts.maxBytes),
      truncated: stdout.length > opts.maxBytes || stderr.length > opts.maxBytes,
      timedOut: r.timedOut ?? false,
    };
  }
  warmed: string[] = [];
  async warm(image: string) {
    this.warmed.push(image);
    return 5;
  }
  execScripts: string[] = [];
  execStreamExit = 0;
  async execStream(
    id: string,
    cmd: string[],
    input: Buffer | undefined,
    onLine: (l: string) => void,
  ) {
    this.execScripts.push(input?.toString() ?? "");
    onLine("$ fake setup output");
    return this.execStreamExit;
  }
  async imageExists(tag: string) {
    return this.images.has(tag);
  }
  async buildImage(tag: string, dockerfile: string, onLine: (l: string) => void) {
    this.builds.push({ tag, dockerfile });
    onLine("Step 1/4 : FROM base");
    if (this.buildFails) throw new Error("E: Unable to locate package nope");
    this.images.add(tag);
  }
  async ownerOf(id: string) {
    return this.containers.has(id) ? (this.owners.get(id) ?? null) : null;
  }
  async countRunning(ownerId: string) {
    return [...this.containers.keys()].filter((id) => this.owners.get(id) === ownerId).length;
  }
  async state(id: string): Promise<RuntimeState> {
    return this.containers.get(id) ?? "missing";
  }
}
