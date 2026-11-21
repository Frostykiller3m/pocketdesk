import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/client";
import { users, vaultSecrets } from "../db/schema";
import { createTestDb } from "../db/test-db";
import { BurnService } from "../wipe/burn";
import { FakeWorker } from "../workspaces/fake-worker";
import { WorkspaceService } from "../workspaces/service";
import { MAX_SECRETS, Vault } from "./vault";

const master = randomBytes(32);
let db: Db;
let close: () => Promise<void>;
let vault: Vault;
let alice: string;
let bob: string;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  vault = new Vault(db, () => master);
  alice = (await db.insert(users).values({ email: "a@example.com" }).returning())[0]!.id;
  bob = (await db.insert(users).values({ email: "b@example.com" }).returning())[0]!.id;
});
afterEach(async () => close());

describe("Vault", () => {
  it("stores values only wrapped, lists names only, and reveals them for the owner", async () => {
    await vault.set(alice, { name: "GH_TOKEN", value: "ghp_abc123" });
    await vault.set(alice, { name: "API_KEY", value: "sk-xyz" });
    const listed = await vault.list(alice);
    expect(listed.map((s) => s.name)).toEqual(["API_KEY", "GH_TOKEN"]);
    expect(JSON.stringify(listed)).not.toContain("ghp_abc123");
    const rows = await db.select().from(vaultSecrets);
    expect(
      rows.every((r) => r.valueWrapped.startsWith("v1.") && !r.valueWrapped.includes("ghp_")),
    ).toBe(true);
    expect(await vault.reveal(alice)).toEqual({ GH_TOKEN: "ghp_abc123", API_KEY: "sk-xyz" });
  });

  it("replaces a value with the same name", async () => {
    await vault.set(alice, { name: "TOKEN", value: "one" });
    await vault.set(alice, { name: "TOKEN", value: "two" });
    expect(await vault.reveal(alice)).toEqual({ TOKEN: "two" });
  });

  it("validates names, reserved names, sizes and the limit", async () => {
    for (const name of ["lower", "1X", "A-B", "HOME", "PATH", "LD_PRELOAD", "POCKETDESK_X", ""]) {
      await expect(vault.set(alice, { name, value: "v" })).rejects.toMatchObject({
        code: "invalid",
      });
    }
    await expect(vault.set(alice, { name: "BIG", value: "x".repeat(4097) })).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(vault.set(alice, { name: "EMPTY", value: "" })).rejects.toMatchObject({
      code: "invalid",
    });
    for (let i = 0; i < MAX_SECRETS; i++) await vault.set(alice, { name: `S${i}`, value: "v" });
    await expect(vault.set(alice, { name: "ONE_MORE", value: "v" })).rejects.toMatchObject({
      code: "limit",
    });
  });

  it("keeps users apart, even if a wrapped value is copied to another user", async () => {
    await vault.set(alice, { name: "TOKEN", value: "alice-secret" });
    expect(await vault.list(bob)).toEqual([]);
    expect(await vault.reveal(bob)).toEqual({});
    await expect(vault.remove(bob, "TOKEN")).rejects.toMatchObject({ code: "not_found" });
    const [row] = await db.select().from(vaultSecrets);
    await db
      .insert(vaultSecrets)
      .values({ userId: bob, name: "TOKEN", valueWrapped: row!.valueWrapped });
    await expect(vault.reveal(bob)).rejects.toThrow();
  });

  it("a wrapped value can't be moved to another name", async () => {
    await vault.set(alice, { name: "A", value: "secret-a" });
    await db.update(vaultSecrets).set({ name: "B" }).where(eq(vaultSecrets.name, "A"));
    await expect(vault.reveal(alice)).rejects.toThrow();
  });

  it("start sends the secrets to the worker; Burn everything deletes them", async () => {
    const worker = new FakeWorker();
    const ws = new WorkspaceService(db, worker, undefined, undefined, (u) => vault.reveal(u));
    await vault.set(alice, { name: "GH_TOKEN", value: "ghp_abc123" });
    const w = await ws.create(alice, { name: "x", template: "python-ds" });
    await ws.start(alice, w.id);
    expect(worker.bodies[0]!.secrets).toEqual({ GH_TOKEN: "ghp_abc123" });

    const burn = new BurnService(db, worker, ws, "cert-secret-0123456789abc", undefined, vault);
    const cert = await burn.burnEverything(alice, { confirm: "burn everything" });
    expect(await vault.list(alice)).toEqual([]);
    expect((cert.body.steps as { action: string }[]).map((s) => s.action)).toContain(
      "delete secrets",
    );
  });

  it("sends no secrets field when there are none", async () => {
    const worker = new FakeWorker();
    const ws = new WorkspaceService(db, worker, undefined, undefined, (u) => vault.reveal(u));
    const w = await ws.create(alice, { name: "x", template: "python-ds" });
    await ws.start(alice, w.id);
    expect(worker.bodies[0]!.secrets).toBeUndefined();
  });
});
