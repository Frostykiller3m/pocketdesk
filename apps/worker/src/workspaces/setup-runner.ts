import type { ContainerRuntime } from "./runtime.js";
import { setupScript, type SetupRequest } from "./build.js";

export interface SetupState {
  state: "idle" | "running" | "done" | "failed";
  lines: string[];
  exitCode: number | null;
  startedAt: string | null;
  finishedAt: string | null;
}

const MAX_LINES = 500;

/** Runs repo setup inside workspaces in the background and keeps a short log per workspace. */
export class SetupRunner {
  private readonly states = new Map<string, SetupState>();
  constructor(private readonly runtime: ContainerRuntime) {}

  get(workspaceId: string): SetupState {
    return (
      this.states.get(workspaceId) ?? {
        state: "idle",
        lines: [],
        exitCode: null,
        startedAt: null,
        finishedAt: null,
      }
    );
  }

  /** Starts setup; returns immediately. Refuses while one is running. */
  start(workspaceId: string, req: SetupRequest): SetupState {
    const script = setupScript(req); // validates before anything runs
    if (this.get(workspaceId).state === "running") throw new Error("setup already running");
    const st: SetupState = {
      state: "running",
      lines: [],
      exitCode: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.states.set(workspaceId, st);
    const push = (line: string) => {
      st.lines.push(line);
      if (st.lines.length > MAX_LINES) st.lines.splice(0, st.lines.length - MAX_LINES);
    };
    void this.runtime
      .execStream(workspaceId, ["/bin/sh", "-s"], Buffer.from(script), push)
      .then((code) => {
        st.exitCode = code;
        st.state = code === 0 ? "done" : "failed";
      })
      .catch((err: Error) => {
        push(`! setup could not run: ${err.message}`);
        st.state = "failed";
      })
      .finally(() => {
        st.finishedAt = new Date().toISOString();
      });
    return st;
  }

  forget(workspaceId: string): void {
    this.states.delete(workspaceId);
  }
}
