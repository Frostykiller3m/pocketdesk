import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Needs a real POSIX shell (/bin/sh, executable shebang scripts on PATH): runs in CI and WSL,
// skipped on plain Windows.
const noPosixShell = process.platform === "win32";
import { ClaudeStructured, type MessagesCreate } from "../ai/claude";
import type { Db } from "../db/client";
import { recaps, users } from "../db/schema";
import { createTestDb } from "../db/test-db";
import { BurnService } from "../wipe/burn";
import { FakeWorker } from "../workspaces/fake-worker";
import { WorkspaceService } from "../workspaces/service";
import { scrubSecrets } from "./filter";
import { RecapService } from "./recap";
// The worker's collector script, run here with a real shell and real git.
import { COLLECT_SCRIPT } from "../../../worker/src/workspaces/collect";

describe("scrubSecrets", () => {
  it.each([
    ["export GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789", "ghp_"],
    ["curl -H 'x-api-key: sk-ant-api03-AbCdEf123456_-xyz'", "sk-ant-"],
    ["OPENAI=sk-proj-abcdefghijklmnopqrstuvwxyz123456", "sk-proj-"],
    ["aws AKIAIOSFODNN7EXAMPLE", "AKIAIOSFODNN7EXAMPLE"],
    ["psql postgres://admin:hunter2pass@db:5432/x", "hunter2pass"],
    ["mysql --password=Sup3rS3cret!", "Sup3rS3cret"],
    ["password = 'correct horse'", "correct"],
    [
      "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "eyJhbGci",
    ],
    ["key Zx9QmL2vR7tK4pW8nB3cY6hJ1fD5gS0aE2uI", "Zx9QmL2vR7"],
    [
      "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n-----END OPENSSH PRIVATE KEY-----",
      "b3BlbnNzaC1rZXk",
    ],
  ])("removes %s", (input, leak) => {
    expect(scrubSecrets(input)).not.toContain(leak);
  });

  it("removes the user's own vault values and keeps normal text", () => {
    expect(scrubSecrets("token is my-custom-value ok", ["my-custom-value"])).toBe(
      "token is [redacted] ok",
    );
    const normal =
      "git commit -m 'fix parser' && pytest -q tests/test_parser.py\n3c7baaa05ab4f1e2d3c4b5a6978877665544332 merged";
    expect(scrubSecrets(normal)).toBe(normal);
    expect(
      scrubSecrets("/home/pocketdesk/projects/stats-assignment/notebooks/analysis_final_v2.ipynb"),
    ).not.toContain("[redacted]");
  });
});

describe("collector script (real sh + git)", () => {
  it.skipIf(noPosixShell)(
    "reports history, git state and recent files, and survives missing tools",
    () => {
      const home = mkdtempSync(join(tmpdir(), "pd-collect-"));
      writeFileSync(join(home, ".bash_history"), "cd stats\npython analyse.py\n");
      const repo = join(home, "stats");
      execFileSync("mkdir", ["-p", repo]);
      const git = (...a: string[]) =>
        execFileSync("git", a, {
          cwd: repo,
          env: {
            ...process.env,
            HOME: home,
            GIT_AUTHOR_NAME: "a",
            GIT_AUTHOR_EMAIL: "a@x",
            GIT_COMMITTER_NAME: "a",
            GIT_COMMITTER_EMAIL: "a@x",
          },
        });
      git("init", "-q");
      writeFileSync(join(repo, "analyse.py"), "print(1)\n");
      git("add", ".");
      git("commit", "-qm", "first analysis");
      writeFileSync(join(repo, "analyse.py"), "print(2)\n");
      const out = execFileSync("/bin/sh", ["-s"], {
        input: COLLECT_SCRIPT,
        env: { HOME: home, PATH: process.env.PATH } as unknown as NodeJS.ProcessEnv,
      }).toString();
      expect(out).toContain("python analyse.py");
      expect(out).toContain("first analysis");
      expect(out).toMatch(/M analyse\.py/);
      expect(out).toContain("stats/analyse.py");
      const bare = execFileSync("/bin/sh", ["-s"], {
        input: COLLECT_SCRIPT,
        env: { HOME: home, PATH: "/nonexistent" } as unknown as NodeJS.ProcessEnv,
      }).toString();
      expect(bare).toContain("## git");
    },
  );
});

describe("recaps", () => {
  let db: Db;
  let close: () => Promise<void>;
  const master = randomBytes(32);
  let alice: string;
  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    alice = (await db.insert(users).values({ email: "a@x.io" }).returning())[0]!.id;
  });
  afterEach(async () => close());

  const fakeAi = (answer: unknown) => {
    const seen: string[] = [];
    const create: MessagesCreate = async (body) => {
      seen.push(JSON.stringify({ system: body.system, messages: body.messages }));
      return {
        content: [{ type: "tool_use", id: "t", name: body.tool_choice.name, input: answer }],
      };
    };
    return { ai: new ClaudeStructured(create, "m"), seen };
  };

  it("scrubs before Claude sees it, scrubs Claude's answer, stores it wrapped, returns latest", async () => {
    const svc = new RecapService(db, () => master);
    const { ai, seen } = fakeAi({
      summary: "Fixing the parser; token ghp_abcdefghijklmnopqrstuvwxyz0123456789 noted",
      stillRunning: ["flask on :8000"],
      nextSteps: ["run pytest"],
    });
    await svc.write(
      ai,
      alice,
      { id: "ws-a", name: "Stats" },
      "export GH=ghp_abcdefghijklmnopqrstuvwxyz0123456789\nVAULTVAL123\npytest",
      ["VAULTVAL123"],
    );
    expect(seen[0]).not.toContain("ghp_abcdef");
    expect(seen[0]).not.toContain("VAULTVAL123");
    expect(seen[0]).toContain("UNTRUSTED");
    const [row] = await db.select().from(recaps);
    expect(row!.bodyWrapped).toMatch(/^v1\./);
    expect(row!.bodyWrapped).not.toContain("parser");
    const [latest] = await svc.latest(alice);
    expect(latest).toMatchObject({
      workspaceName: "Stats",
      stillRunning: ["flask on :8000"],
      nextSteps: ["run pytest"],
    });
    expect(latest!.summary).not.toContain("ghp_");
  });

  it("stopping a running workspace collects activity first; opt-out stops it and deletes recaps", async () => {
    const worker = new FakeWorker();
    const svc = new RecapService(db, () => master);
    const collected: string[] = [];
    const ws = new WorkspaceService(db, worker, undefined, undefined, undefined, async (u, w) => {
      if (!(await svc.enabled(u))) return;
      collected.push((await worker.collect(w.id)).text);
    });
    const w = await ws.create(alice, { name: "x", template: "python-ds" });
    await ws.start(alice, w.id);
    await ws.stop(alice, w.id);
    expect(worker.calls).toEqual([`start:${w.id}`, `collect:${w.id}`, `stop:${w.id}`]);
    expect(collected).toHaveLength(1);

    await svc.write(
      fakeAi({ summary: "s", stillRunning: [], nextSteps: [] }).ai,
      alice,
      { id: w.id, name: "x" },
      "pytest",
      [],
    );
    await svc.setEnabled(alice, false);
    expect(await svc.latest(alice)).toEqual([]);
    await ws.start(alice, w.id);
    await ws.stop(alice, w.id);
    expect(collected).toHaveLength(1);
  });

  it("burning deletes recaps", async () => {
    const worker = new FakeWorker();
    const svc = new RecapService(db, () => master);
    const ws = new WorkspaceService(db, worker);
    const w = await ws.create(alice, { name: "x", template: "python-ds" });
    await svc.write(
      fakeAi({ summary: "s", stillRunning: [], nextSteps: [] }).ai,
      alice,
      { id: w.id, name: "x" },
      "pytest",
      [],
    );
    const burn = new BurnService(
      db,
      worker,
      ws,
      "cert-secret-0123456789abc",
      undefined,
      undefined,
      svc,
    );
    await burn.burnWorkspace(alice, w.id, { confirm: "x" });
    expect(await svc.latest(alice)).toEqual([]);
  });
});
