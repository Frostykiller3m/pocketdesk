import { eq } from "drizzle-orm";
import { WorkspaceId } from "@pocketdesk/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../db/client";
import { auditLogs, users, workspaces } from "../db/schema";
import { createTestDb } from "../db/test-db";
import { apiHandler, isSameOrigin } from "../http/api";
import { FakeWorker } from "./fake-worker";
import { ActivityTracker, reap } from "./reaper";
import {
  makeWorkspaceId,
  MAX_WORKSPACES_PER_USER,
  ServiceError,
  WorkspaceService,
} from "./service";

let db: Db;
let close: () => Promise<void>;
let worker: FakeWorker;
let svc: WorkspaceService;
let alice: string;
let bob: string;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  worker = new FakeWorker();
  svc = new WorkspaceService(db, worker);
  alice = (await db.insert(users).values({ email: "alice@example.com" }).returning())[0]!.id;
  bob = (await db.insert(users).values({ email: "bob@example.com" }).returning())[0]!.id;
});
afterEach(async () => close());

const actions = async () => (await db.select().from(auditLogs)).map((a) => a.action);

describe("makeWorkspaceId", () => {
  it("always produces a valid, URL-safe id", () => {
    for (const name of [
      "My Data App!",
      "  ",
      "---",
      "Ünïcødé stats",
      "9 lives",
      "a".repeat(80),
      "../../etc",
    ]) {
      expect(WorkspaceId.safeParse(makeWorkspaceId(name)).success).toBe(true);
    }
    expect(makeWorkspaceId("My Data App!", () => "abc123")).toBe("my-data-app-abc123");
  });
});

describe("WorkspaceService", () => {
  it("creates, starts, stops and deletes a workspace, auditing each step", async () => {
    const w = await svc.create(alice, { name: "Stats HW", template: "python-ds" });
    expect(w.status).toBe("stopped");

    const started = await svc.start(alice, w.id);
    expect(started.status).toBe("running");
    expect(started.startedAt).toBeInstanceOf(Date);
    expect(worker.running.has(w.id)).toBe(true);

    const stopped = await svc.stop(alice, w.id);
    expect(stopped.status).toBe("stopped");
    expect(stopped.startedAt).toBeNull();

    await svc.delete(alice, w.id);
    expect(await svc.list(alice)).toHaveLength(0);
    expect(await actions()).toEqual([
      "workspace.created",
      "workspace.started",
      "workspace.stopped",
      "workspace.deleted",
    ]);
  });

  it("never lets another user see, start, stop or delete your workspace", async () => {
    const w = await svc.create(alice, { name: "Private", template: "python-ds" });
    expect(await svc.list(bob)).toHaveLength(0);
    for (const op of [svc.start.bind(svc), svc.stop.bind(svc), svc.delete.bind(svc)]) {
      await expect(op(bob, w.id)).rejects.toMatchObject({ code: "not_found" });
    }
    expect(worker.calls).toEqual([]);
  });

  it("validates input and enforces the per-user limit", async () => {
    await expect(svc.create(alice, { name: "", template: "python-ds" })).rejects.toBeInstanceOf(
      ServiceError,
    );
    await expect(svc.create(alice, { name: "x", template: "nope" })).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(svc.create(alice, null)).rejects.toMatchObject({ code: "invalid" });
    for (let i = 0; i < MAX_WORKSPACES_PER_USER; i++) {
      await svc.create(alice, { name: `ws ${i}`, template: "python-ds" });
    }
    await expect(
      svc.create(alice, { name: "one more", template: "python-ds" }),
    ).rejects.toMatchObject({ code: "limit" });
  });

  it("marks a failed start as error without leaking worker details", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const w = await svc.create(alice, { name: "Boom", template: "python-ds" });
    worker.failStart = true;
    const err = await svc.start(alice, w.id).catch((e: Error) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as Error).message).not.toContain("secret");
    const [row] = await db.select().from(workspaces).where(eq(workspaces.id, w.id));
    expect(row?.status).toBe("error");
    expect(row?.lastError).toBe("Could not start the workspace");
    // It can be started again after the error.
    worker.failStart = false;
    expect((await svc.start(alice, w.id)).status).toBe("running");
    quiet.mockRestore();
  });

  it("start and stop are idempotent", async () => {
    const w = await svc.create(alice, { name: "Twice", template: "python-ds" });
    await svc.start(alice, w.id);
    await svc.start(alice, w.id);
    await svc.stop(alice, w.id);
    await svc.stop(alice, w.id);
    expect(worker.calls).toEqual([`start:${w.id}`, `stop:${w.id}`]);
  });

  it("reconciles a running record whose container disappeared", async () => {
    const w = await svc.create(alice, { name: "Crash", template: "python-ds" });
    await svc.start(alice, w.id);
    worker.running.clear(); // host rebooted
    expect((await svc.reconcile(alice, w.id)).status).toBe("stopped");
  });
});

describe("reaper", () => {
  const MIN = 60_000;
  const limits = { idleMs: 30 * MIN, maxRuntimeMs: 8 * 60 * MIN };

  it("stops idle and over-time workspaces and leaves active ones alone", async () => {
    const now = new Date("2026-12-01T12:00:00Z");
    const make = async (name: string, startedMinAgo: number, usedMinAgo: number) => {
      const w = await svc.create(alice, { name, template: "python-ds" });
      await svc.start(alice, w.id);
      await db
        .update(workspaces)
        .set({
          startedAt: new Date(now.getTime() - startedMinAgo * MIN),
          lastUsedAt: new Date(now.getTime() - usedMinAgo * MIN),
        })
        .where(eq(workspaces.id, w.id));
      return w.id;
    };
    const active = await make("active", 60, 2);
    const idle = await make("idle", 60, 31);
    const old = await make("old", 8 * 60 + 1, 1);

    const stopped = await reap(db, svc, now, limits);
    expect(stopped).toEqual(
      expect.arrayContaining([
        { id: idle, reason: "idle" },
        { id: old, reason: "max_runtime" },
      ]),
    );
    expect(stopped).toHaveLength(2);
    expect(worker.running.has(active)).toBe(true);
    expect(await actions()).toEqual(
      expect.arrayContaining(["workspace.idle_stopped", "workspace.max_runtime_stopped"]),
    );
  });

  it("activity tracker writes at most once per interval", async () => {
    const w = await svc.create(alice, { name: "Touch", template: "python-ds" });
    let t = Date.parse("2026-12-01T12:00:00Z");
    const tracker = new ActivityTracker(db, 60_000, () => t);
    expect(await tracker.touch(w.id)).toBe(true);
    t += 10_000;
    expect(await tracker.touch(w.id)).toBe(false);
    t += 60_000;
    expect(await tracker.touch(w.id)).toBe(true);
    const [row] = await db.select().from(workspaces).where(eq(workspaces.id, w.id));
    expect(row?.lastUsedAt?.getTime()).toBe(t);
  });
});

describe("API guard", () => {
  const PUBLIC = "https://pocketdesk.localhost";
  const req = (method: string, headers: Record<string, string>) =>
    new Request(`${PUBLIC}/api/workspaces`, { method, headers });

  it("accepts same-origin requests and rejects cross-site ones", () => {
    expect(isSameOrigin(req("POST", { "sec-fetch-site": "same-origin" }), PUBLIC)).toBe(true);
    expect(isSameOrigin(req("POST", { "sec-fetch-site": "cross-site" }), PUBLIC)).toBe(false);
    expect(isSameOrigin(req("POST", { "sec-fetch-site": "same-site" }), PUBLIC)).toBe(false);
    expect(isSameOrigin(req("POST", { origin: PUBLIC }), PUBLIC)).toBe(true);
    expect(isSameOrigin(req("POST", { origin: "https://ws.pocketdesk.localhost" }), PUBLIC)).toBe(
      false,
    );
    expect(isSameOrigin(req("POST", {}), PUBLIC)).toBe(false);
  });

  it("maps errors to status codes and blocks cross-origin writes before auth", async () => {
    const deps = { getUserId: async () => "u1", publicUrl: PUBLIC };
    const ok = { "sec-fetch-site": "same-origin" };
    expect(
      (await apiHandler(req("POST", { "sec-fetch-site": "cross-site" }), deps, async () => ({})))
        .status,
    ).toBe(403);
    expect(
      (
        await apiHandler(
          req("GET", {}),
          { ...deps, getUserId: async () => undefined },
          async () => ({}),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await apiHandler(req("POST", ok), deps, async () => {
          throw new ServiceError("not_found", "x");
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await apiHandler(req("POST", ok), deps, async () => {
          throw new ServiceError("worker_failed", "x");
        })
      ).status,
    ).toBe(502);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const crash = await apiHandler(req("POST", ok), deps, async () => {
      throw new Error("secret detail");
    });
    expect(crash.status).toBe(500);
    expect(await crash.text()).not.toContain("secret");
    quiet.mockRestore();
  });
});

describe("Lab mode starts", () => {
  it("passes lab to the worker and won't mix modes on a running workspace", async () => {
    const w = await svc.create(alice, { name: "Lab", template: "python-ds" });
    const started = await svc.start(alice, w.id, { lab: true });
    expect(started.labMode).toBe(true);
    expect(worker.bodies.at(-1)?.lab).toBe(true);
    await expect(svc.start(alice, w.id)).rejects.toThrow(/Lab mode/);
    await expect(svc.start(alice, w.id, { lab: true })).resolves.toBeTruthy();
    await svc.stop(alice, w.id);
    const again = await svc.start(alice, w.id);
    expect(again.labMode).toBe(false);
    expect(worker.bodies.at(-1)?.lab).toBeUndefined();
    await expect(svc.start(alice, w.id, { lab: true })).rejects.toThrow(/personal device/);
  });
});
