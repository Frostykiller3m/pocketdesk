import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../db/client";
import { users } from "../db/schema";
import { createTestDb } from "../db/test-db";
import { FakeWorker } from "../workspaces/fake-worker";
import { WorkspaceService } from "../workspaces/service";
import { getOrCreateHomeKey } from "./home-key";
import { masterKeyFrom, unwrap, wrap } from "./wrap";

const master = randomBytes(32);

describe("wrap / unwrap", () => {
  it("round-trips and is randomised", () => {
    const secret = randomBytes(32);
    const a = wrap(master, secret, "ctx");
    expect(unwrap(master, a, "ctx").equals(secret)).toBe(true);
    expect(wrap(master, secret, "ctx")).not.toBe(a);
    expect(a.startsWith("v1.")).toBe(true);
    expect(a).not.toContain(secret.toString("base64url"));
  });

  it("fails with the wrong master key, wrong context, or any tampering", () => {
    const w = wrap(master, randomBytes(32), "user:a");
    expect(() => unwrap(randomBytes(32), w, "user:a")).toThrow();
    expect(() => unwrap(master, w, "user:b")).toThrow();
    const raw = Buffer.from(w.slice(3), "base64url");
    raw[raw.length - 1]! ^= 1;
    expect(() => unwrap(master, `v1.${raw.toString("base64url")}`, "user:a")).toThrow();
    expect(() => unwrap(master, "v2.abc", "user:a")).toThrow();
  });

  it("validates the master key", () => {
    expect(() => masterKeyFrom(undefined)).toThrow(/VAULT_MASTER_KEY/);
    expect(() => masterKeyFrom(Buffer.alloc(16).toString("base64"))).toThrow();
    expect(masterKeyFrom(master.toString("base64")).equals(master)).toBe(true);
  });
});

describe("home keys", () => {
  let db: Db;
  let close: () => Promise<void>;
  let alice: string;
  let bob: string;

  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    alice = (await db.insert(users).values({ email: "a@example.com" }).returning())[0]!.id;
    bob = (await db.insert(users).values({ email: "b@example.com" }).returning())[0]!.id;
  });
  afterEach(async () => close());

  it("creates a key once, stores it only wrapped, and returns the same key later", async () => {
    const k1 = await getOrCreateHomeKey(db, master, alice);
    const k2 = await getOrCreateHomeKey(db, master, alice);
    expect(k1.length).toBe(32);
    expect(k2.equals(k1)).toBe(true);
    const [row] = await db
      .select()
      .from(users)
      .where((await import("drizzle-orm")).eq(users.id, alice));
    expect(row!.homeKeyWrapped).toMatch(/^v1\./);
    expect(row!.homeKeyWrapped).not.toContain(k1.toString("base64"));
    expect(row!.homeKeyWrapped).not.toContain(k1.toString("base64url"));
  });

  it("gives each user a different key, bound to that user", async () => {
    const a = await getOrCreateHomeKey(db, master, alice);
    const b = await getOrCreateHomeKey(db, master, bob);
    expect(a.equals(b)).toBe(false);
    // Copying Alice's wrapped key onto Bob's row doesn't give Bob Alice's key.
    const { eq } = await import("drizzle-orm");
    const [ra] = await db.select().from(users).where(eq(users.id, alice));
    await db.update(users).set({ homeKeyWrapped: ra!.homeKeyWrapped }).where(eq(users.id, bob));
    await expect(getOrCreateHomeKey(db, master, bob)).rejects.toThrow();
  });

  it("concurrent first starts agree on one key", async () => {
    const keys = await Promise.all([1, 2, 3, 4].map(() => getOrCreateHomeKey(db, master, alice)));
    expect(new Set(keys.map((k) => k.toString("hex"))).size).toBe(1);
  });

  it("the workspace service sends the home key to the worker on start and zeroes it", async () => {
    const worker = new FakeWorker();
    let handedOut: Buffer | undefined;
    const svc = new WorkspaceService(db, worker, undefined, async (u) => {
      handedOut = await getOrCreateHomeKey(db, master, u);
      return handedOut;
    });
    const w = await svc.create(alice, { name: "enc", template: "python-ds" });
    await svc.start(alice, w.id);
    const expected = (await getOrCreateHomeKey(db, master, alice)).toString("base64");
    expect(worker.bodies[0]!.homeKey).toBe(expected);
    expect(handedOut!.equals(Buffer.alloc(32))).toBe(true);
  });

  it("a missing master key makes start fail cleanly", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const worker = new FakeWorker();
    const svc = new WorkspaceService(db, worker, undefined, async () => {
      throw new Error("VAULT_MASTER_KEY must be 32 bytes");
    });
    const w = await svc.create(alice, { name: "nokey", template: "python-ds" });
    await expect(svc.start(alice, w.id)).rejects.toMatchObject({ code: "worker_failed" });
    expect(worker.calls).toEqual([]);
    quiet.mockRestore();
  });
});
