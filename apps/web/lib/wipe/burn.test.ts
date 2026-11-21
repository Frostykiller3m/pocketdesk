import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrCreateHomeKey } from "../crypto/home-key";
import type { Db } from "../db/client";
import { auditLogs, users, wipeCertificates, workspaces } from "../db/schema";
import { createTestDb } from "../db/test-db";
import { FakeWorker } from "../workspaces/fake-worker";
import { WorkspaceService } from "../workspaces/service";
import { BurnService } from "./burn";
import { canonicalJson, sealCertificate, verifyCertificate } from "./certificate";

const SECRET = "cert-secret-0123456789abcdef";
const master = randomBytes(32);

let db: Db;
let close: () => Promise<void>;
let worker: FakeWorker;
let ws: WorkspaceService;
let burn: BurnService;
let alice: string;
let bob: string;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  worker = new FakeWorker();
  ws = new WorkspaceService(db, worker, undefined, (u) => getOrCreateHomeKey(db, master, u));
  burn = new BurnService(db, worker, ws, SECRET);
  alice = (await db.insert(users).values({ email: "a@example.com" }).returning())[0]!.id;
  bob = (await db.insert(users).values({ email: "b@example.com" }).returning())[0]!.id;
});
afterEach(async () => close());

describe("certificates", () => {
  it("canonical JSON ignores key order", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: "s" } })).toBe(
      '{"a":{"c":"s","d":[2,{"x":2,"y":1}]},"b":1}',
    );
  });

  it("verifies genuine certificates and rejects any change or wrong key", () => {
    const body = { kind: "everything", steps: [{ action: "destroy home key" }] };
    const seal = sealCertificate(body, SECRET);
    expect(verifyCertificate({ body, ...seal }, SECRET)).toBe(true);
    expect(verifyCertificate({ body: { ...body, kind: "workspace" }, ...seal }, SECRET)).toBe(
      false,
    );
    expect(verifyCertificate({ body, ...seal, signature: "0".repeat(64) }, SECRET)).toBe(false);
    expect(verifyCertificate({ body, ...seal }, "other-secret-0123456789")).toBe(false);
  });
});

describe("Burn workspace", () => {
  it("needs the exact name, stops and deletes the workspace, keeps the home, issues a certificate", async () => {
    const w = await ws.create(alice, { name: "Stats HW", template: "python-ds" });
    await ws.start(alice, w.id);
    await expect(burn.burnWorkspace(alice, w.id, { confirm: "stats hw" })).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(burn.burnWorkspace(alice, w.id, {})).rejects.toMatchObject({ code: "invalid" });

    const cert = await burn.burnWorkspace(alice, w.id, { confirm: "Stats HW" });
    expect(worker.calls).toContain(`stop:${w.id}`);
    expect(worker.calls.some((c) => c.startsWith("burnHome"))).toBe(false);
    expect(await ws.list(alice)).toHaveLength(0);
    expect(cert.kind).toBe("workspace");
    expect(cert.body).toMatchObject({
      homeKeyDestroyed: false,
      target: { workspaces: [{ id: w.id, name: "Stats HW" }] },
    });
    expect(verifyCertificate(cert, SECRET)).toBe(true);
  });

  it("can't touch someone else's workspace", async () => {
    const w = await ws.create(alice, { name: "Mine", template: "python-ds" });
    await expect(burn.burnWorkspace(bob, w.id, { confirm: "Mine" })).rejects.toMatchObject({
      code: "not_found",
    });
    expect(await ws.list(alice)).toHaveLength(1);
  });
});

describe("Burn everything", () => {
  it("stops everything, destroys the home key BEFORE asking the worker, then deletes all workspaces", async () => {
    const a = await ws.create(alice, { name: "A", template: "python-ds" });
    const b = await ws.create(alice, { name: "B", template: "python-ds" });
    await ws.start(alice, a.id);
    await ws.start(alice, b.id);
    const keyBefore = (await db.select().from(users).where(eq(users.id, alice)))[0]!.homeKeyWrapped;
    expect(keyBefore).toMatch(/^v1\./);

    let keyWhenWorkerCalled: string | null | undefined = "unset";
    let runningWhenWorkerCalled = -1;
    worker.onBurn = async () => {
      keyWhenWorkerCalled = (await db.select().from(users).where(eq(users.id, alice)))[0]!
        .homeKeyWrapped;
      runningWhenWorkerCalled = worker.running.size;
    };

    await expect(burn.burnEverything(alice, { confirm: "burn it" })).rejects.toMatchObject({
      code: "invalid",
    });
    const cert = await burn.burnEverything(alice, { confirm: "Burn Everything", fullPasses: 1 });

    expect(keyWhenWorkerCalled).toBeNull();
    expect(runningWhenWorkerCalled).toBe(0);
    expect(worker.calls).toContain(`burnHome:${alice}:1`);
    expect(await ws.list(alice)).toHaveLength(0);
    expect(cert.body).toMatchObject({
      kind: "everything",
      homeKeyDestroyed: true,
      home: { storage: "luks", keySlotsErased: 1, fullPasses: 1 },
    });
    expect((cert.body.steps as { action: string }[]).map((s) => s.action)).toEqual([
      "stop",
      "stop",
      "destroy home key",
      "destroy home",
      "delete",
    ]);
    expect(verifyCertificate(cert, SECRET)).toBe(true);
    expect((await db.select().from(auditLogs)).map((r) => r.action)).toContain("home.burned");
  });

  it("a new home key is created after burning, so old data stays unreadable", async () => {
    const before = await getOrCreateHomeKey(db, master, alice);
    await burn.burnEverything(alice, { confirm: "burn everything" });
    const after = await getOrCreateHomeKey(db, master, alice);
    expect(after.equals(before)).toBe(false);
  });

  it("if the worker fails, the key is still gone and the error says so", async () => {
    await ws.create(alice, { name: "A", template: "python-ds" });
    await getOrCreateHomeKey(db, master, alice);
    worker.failBurn = true;
    const err = await burn
      .burnEverything(alice, { confirm: "burn everything" })
      .catch((e: Error) => e);
    expect((err as Error).message).toMatch(/key is already destroyed/);
    expect(
      (await db.select().from(users).where(eq(users.id, alice)))[0]!.homeKeyWrapped,
    ).toBeNull();
    expect(await db.select().from(wipeCertificates)).toHaveLength(0);
  });

  it("only touches the caller's data", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const bobs = await ws.create(bob, { name: "Bob's", template: "python-ds" });
    await getOrCreateHomeKey(db, master, bob);
    await burn.burnEverything(alice, { confirm: "burn everything" });
    expect(await ws.list(bob)).toHaveLength(1);
    expect(await db.select().from(workspaces).where(eq(workspaces.id, bobs.id))).toHaveLength(1);
    expect((await db.select().from(users).where(eq(users.id, bob)))[0]!.homeKeyWrapped).toMatch(
      /^v1\./,
    );
    expect(await burn.list(bob)).toHaveLength(0);
    await expect(burn.get(bob, (await burn.list(alice))[0]!.id)).rejects.toMatchObject({
      code: "not_found",
    });
    quiet.mockRestore();
  });
});
