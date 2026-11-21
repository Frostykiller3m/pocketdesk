import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/client";
import { pushSubscriptions, users, workspaces } from "../db/schema";
import { createTestDb } from "../db/test-db";
import { FakeWorker } from "../workspaces/fake-worker";
import { pollSetups, warnBeforeStop } from "../workspaces/reaper";
import { WorkspaceService } from "../workspaces/service";
import { PushService, type PushMessage, type PushSender } from "./push";

class FakeSender implements PushSender {
  sent: { endpoint: string; message: PushMessage }[] = [];
  gone = new Set<string>();
  async send(sub: { endpoint: string }, message: PushMessage) {
    if (this.gone.has(sub.endpoint)) return "gone" as const;
    this.sent.push({ endpoint: sub.endpoint, message });
    return "ok" as const;
  }
}

const sub = (n: number) => ({
  endpoint: `https://push.example.com/send/${n}`,
  keys: { p256dh: `p${n}`, auth: `a${n}` },
});
const msg: PushMessage = { title: "t", body: "b", url: "/dashboard", tag: "x" };

let db: Db;
let close: () => Promise<void>;
let sender: FakeSender;
let push: PushService;
let alice: string;
let bob: string;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  sender = new FakeSender();
  push = new PushService(db, sender);
  alice = (await db.insert(users).values({ email: "a@x.io" }).returning())[0]!.id;
  bob = (await db.insert(users).values({ email: "b@x.io" }).returning())[0]!.id;
});
afterEach(async () => close());

describe("PushService", () => {
  it("only accepts https endpoints with keys", async () => {
    await expect(
      push.subscribe(alice, { endpoint: "http://evil/x", keys: { p256dh: "p", auth: "a" } }),
    ).rejects.toThrow();
    await expect(push.subscribe(alice, { endpoint: "https://x/y" })).rejects.toThrow();
    await push.subscribe(alice, sub(1));
    expect(await push.devices(alice)).toBe(1);
  });

  it("sends to all of the user's devices, honouring per-type prefs", async () => {
    await push.subscribe(alice, sub(1));
    await push.subscribe(alice, sub(2));
    await push.subscribe(bob, sub(3));
    expect(await push.notify(alice, "build", msg)).toBe(2);
    expect(sender.sent.map((s) => s.endpoint)).not.toContain(sub(3).endpoint);
    await push.setPrefs(alice, { build: false });
    expect(await push.prefs(alice)).toEqual({
      build: false,
      autostop: true,
      recap: true,
      approval: true,
    });
    expect(await push.notify(alice, "build", msg)).toBe(0);
    expect(await push.notify(alice, "recap", msg)).toBe(2);
  });

  it("drops subscriptions the push service says are gone", async () => {
    await push.subscribe(alice, sub(1));
    sender.gone.add(sub(1).endpoint);
    expect(await push.notify(alice, "build", msg)).toBe(0);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(0);
  });

  it("won't let one user unsubscribe another's device", async () => {
    await push.subscribe(alice, sub(1));
    await push.unsubscribe(bob, sub(1).endpoint);
    expect(await push.devices(alice)).toBe(1);
    await push.unsubscribe(alice, sub(1).endpoint);
    expect(await push.devices(alice)).toBe(0);
  });

  it("is a no-op without VAPID keys", async () => {
    const off = new PushService(db, null);
    expect(off.configured).toBe(false);
    expect(await off.notify(alice, "build", msg)).toBe(0);
  });

  it("subscriptions go when the user is deleted", async () => {
    await push.subscribe(alice, sub(1));
    await db.delete(users).where(eq(users.id, alice));
    expect(await db.select().from(pushSubscriptions)).toHaveLength(0);
  });
});

describe("auto-stop warning", () => {
  const MIN = 60_000;
  const limits = { idleMs: 30 * MIN, maxRuntimeMs: 8 * 60 * MIN };

  it("warns once 5 min before the idle stop, and again only after new activity", async () => {
    const svc = new WorkspaceService(db, new FakeWorker());
    await push.subscribe(alice, sub(1));
    const now = new Date("2026-12-01T12:00:00Z");
    const make = async (name: string, usedMinAgo: number) => {
      const w = await svc.create(alice, { name, template: "python-ds" });
      await svc.start(alice, w.id);
      await db
        .update(workspaces)
        .set({
          startedAt: new Date(now.getTime() - 60 * MIN),
          lastUsedAt: new Date(now.getTime() - usedMinAgo * MIN),
        })
        .where(eq(workspaces.id, w.id));
      return w.id;
    };
    const soon = await make("soon", 26);
    await make("fresh", 10);

    expect(await warnBeforeStop(db, push, now, limits)).toEqual([soon]);
    expect(sender.sent[0]!.message.title).toBe("soon stops in 5 minutes");
    expect(await warnBeforeStop(db, push, new Date(now.getTime() + MIN), limits)).toEqual([]);

    // The user comes back, then goes idle again: a new warning.
    const later = new Date(now.getTime() + 40 * MIN);
    await db
      .update(workspaces)
      .set({ lastUsedAt: new Date(later.getTime() - 26 * MIN) })
      .where(eq(workspaces.id, soon));
    expect(await warnBeforeStop(db, push, later, limits)).toContain(soon);
  });
});

describe("setup finished", () => {
  it("fires the hook once, even when nobody is watching the page", async () => {
    const worker = new FakeWorker();
    const svc = new WorkspaceService(db, worker);
    const seen: string[] = [];
    svc.onSetupFinished = (w, state) => seen.push(`${w.name}:${state}`);
    const w = await svc.create(alice, {
      name: "Repo",
      template: "python-ds",
      repo: {
        url: "https://github.com/me/app",
        sha: "a".repeat(40),
        config: {
          template: "python-ds",
          aptPackages: [],
          setupCommands: ["make"],
          ports: [],
          envVarsNeeded: [],
          notes: "",
        },
      },
    });
    await svc.start(alice, w.id);
    expect(await pollSetups(db, svc)).toBe(1);
    worker.setups.set(w.id, { state: "done", lines: ["ok"], exitCode: 0 });
    await pollSetups(db, svc);
    expect(await pollSetups(db, svc)).toBe(0);
    expect(seen).toEqual(["Repo:done"]);
  });
});
