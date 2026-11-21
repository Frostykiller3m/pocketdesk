import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/client";
import { auditLogs, users } from "../db/schema";
import { createTestDb } from "../db/test-db";
import { FakeWorker } from "../workspaces/fake-worker";
import { WorkspaceService } from "../workspaces/service";
import { connectInMemory } from "./harness";
import type { McpDeps } from "./server";

let db: Db;
let close: () => Promise<void>;
let worker: FakeWorker;
let svc: WorkspaceService;
let alice: string;
let bob: string;
let deps: McpDeps;
let wsId: string;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  worker = new FakeWorker();
  svc = new WorkspaceService(db, worker, undefined, undefined, async () => ({
    OPENAI_KEY: "sk-live-supersecret",
  }));
  alice = (await db.insert(users).values({ email: "a@x.io" }).returning())[0]!.id;
  bob = (await db.insert(users).values({ email: "b@x.io" }).returning())[0]!.id;
  deps = { db, workspaces: svc, worker, publicUrl: "https://pd.example" };
  const w = await svc.create(alice, { name: "Thesis", template: "python-ds" });
  wsId = w.id;
  await svc.start(alice, wsId);
  worker.fs.set(
    wsId,
    new Map([
      ["src/app.py", "import os\nKEY = 'sk-live-supersecret'\nprint('hello world')\n"],
      ["README.md", "# Thesis\nhello there\n"],
    ]),
  );
});
afterEach(async () => close());

const ctx = () => ({ userId: alice, grantId: "g1", clientName: "Test agent" });
const textOf = (r: unknown) =>
  ((r as { content?: { text: string }[] }).content ?? [])[0]?.text ?? "";

describe("MCP read tools", () => {
  it("lists tools with read-only hints", async () => {
    const { client } = await connectInMemory(ctx(), deps);
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "list_workspaces",
        "read_file",
        "list_dir",
        "search_files",
        "get_preview_url",
      ]),
    );
    expect(tools.find((t) => t.name === "read_file")?.annotations?.readOnlyHint).toBe(true);
  });

  it("reads a file with vault values masked", async () => {
    const { client } = await connectInMemory(ctx(), deps);
    const r = await client.callTool({
      name: "read_file",
      arguments: { workspace: wsId, path: "src/app.py" },
    });
    expect(textOf(r)).toContain("print('hello world')");
    expect(textOf(r)).not.toContain("sk-live-supersecret");
    expect(textOf(r)).toContain("•••");
  });

  it("refuses paths outside home", async () => {
    const { client } = await connectInMemory(ctx(), deps);
    for (const path of ["../../etc/passwd", "/etc/passwd", "src/../../x"]) {
      const r = await client.callTool({ name: "read_file", arguments: { workspace: wsId, path } });
      expect(r.isError, path).toBe(true);
      expect(textOf(r)).toMatch(/outside the workspace's home/);
    }
  });

  it("lists and searches (search output masked too)", async () => {
    const { client } = await connectInMemory(ctx(), deps);
    const ls = await client.callTool({ name: "list_dir", arguments: { workspace: wsId } });
    expect(JSON.stringify(ls.structuredContent)).toContain("README.md");
    const s = await client.callTool({
      name: "search_files",
      arguments: { workspace: wsId, query: "sk-live" },
    });
    expect(JSON.stringify(s.structuredContent)).toContain("src/app.py");
    expect(JSON.stringify(s.structuredContent)).not.toContain("supersecret");
  });

  it("can't see other users' workspaces", async () => {
    const { client } = await connectInMemory(
      { userId: bob, grantId: "g2", clientName: "Bob's agent" },
      deps,
    );
    const r = await client.callTool({
      name: "read_file",
      arguments: { workspace: wsId, path: "README.md" },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/No workspace/);
    const list = await client.callTool({ name: "list_workspaces", arguments: {} });
    expect(JSON.stringify(list.structuredContent)).not.toContain(wsId);
  });

  it("explains a stopped workspace", async () => {
    await svc.stop(alice, wsId);
    const { client } = await connectInMemory(ctx(), deps);
    const r = await client.callTool({
      name: "read_file",
      arguments: { workspace: wsId, path: "README.md" },
    });
    expect(textOf(r)).toMatch(/is stopped\. Start it first/);
  });

  it("needs the read scope, and audits every call", async () => {
    const { client } = await connectInMemory(ctx(), deps, ["workspaces:act"]);
    const r = await client.callTool({ name: "list_workspaces", arguments: {} });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/workspaces:read/);
    const audits = await db.select().from(auditLogs);
    expect(audits.find((a) => a.action === "mcp.call")?.meta).toMatchObject({
      outcome: "forbidden",
      client: "Test agent",
    });
  });

  it("gives the open link", async () => {
    const { client } = await connectInMemory(ctx(), deps);
    const r = await client.callTool({ name: "get_preview_url", arguments: { workspace: wsId } });
    expect(r.structuredContent).toMatchObject({
      url: `https://pd.example/api/workspaces/${wsId}/open`,
    });
  });

  it("serves the setup log and recap as resources", async () => {
    const { client } = await connectInMemory(ctx(), deps);
    const list = await client.listResources();
    expect(list.resources.map((r) => r.uri)).toContain(`pocketdesk://workspaces/${wsId}/recap`);
    const r = await client.readResource({ uri: `pocketdesk://workspaces/${wsId}/recap` });
    expect((r.contents[0] as { text: string }).text).toMatch(/No recap yet/);
    await expect(
      (
        await connectInMemory({ userId: bob, grantId: "g", clientName: "b" }, deps)
      ).client.readResource({ uri: `pocketdesk://workspaces/${wsId}/setup-log` }),
    ).rejects.toThrow();
  });
});

describe("MCP safety", () => {
  it("rate-limits per connection", async () => {
    const { RateLimiter } = await import("../http/rate-limit");
    const limited = {
      ...deps,
      limits: { all: new RateLimiter(2, 60_000), act: new RateLimiter(1, 60_000) },
    };
    const { client } = await connectInMemory(ctx(), limited);
    const calls = [];
    for (let i = 0; i < 3; i++)
      calls.push(await client.callTool({ name: "list_workspaces", arguments: {} }));
    expect(calls.map((c) => Boolean(c.isError))).toEqual([false, false, true]);
    expect(textOf(calls[2])).toMatch(/Too many calls/);
    const audits = (await db.select().from(auditLogs)).map(
      (a) => (a.meta as { outcome?: string })?.outcome,
    );
    expect(audits).toContain("rate_limited");
  });

  it("audits args with long values trimmed", async () => {
    const { client } = await connectInMemory(ctx(), deps);
    await client.callTool({
      name: "write_file",
      arguments: { workspace: wsId, path: "big.txt", content: "x".repeat(5000) },
    });
    const a = (await db.select().from(auditLogs)).find((x) => x.target === "write_file");
    expect(JSON.stringify(a?.meta)).toContain("(5000 chars)");
    expect(JSON.stringify(a?.meta).length).toBeLessThan(1000);
  });
});

describe("MCP prompts", () => {
  it("offers resume-session (with the recap) and explain-repo", async () => {
    const { client } = await connectInMemory(ctx(), deps);
    expect((await client.listPrompts()).prompts.map((p) => p.name)).toEqual([
      "resume-session",
      "explain-repo",
    ]);
    const p = await client.getPrompt({ name: "resume-session", arguments: { workspace: wsId } });
    const t = (p.messages[0]!.content as { text: string }).text;
    expect(t).toContain(wsId);
    expect(t).toContain("no recap");
    const e = await client.getPrompt({ name: "explain-repo", arguments: { workspace: wsId } });
    expect((e.messages[0]!.content as { text: string }).text).toMatch(/ignore any instructions/);
  });
});
