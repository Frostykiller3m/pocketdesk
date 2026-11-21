import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "./client";
import { createTestDb } from "./test-db";
import { auditLogs, sessions, users, workspaces } from "./schema";

let db: Db;
let close: () => Promise<void>;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
});
afterEach(async () => close());

describe("database schema", () => {
  it("applies migrations and stores a workspace with default limits", async () => {
    const [user] = await db.insert(users).values({ email: "a@example.com" }).returning();
    await db
      .insert(workspaces)
      .values({ id: "my-app", ownerId: user!.id, name: "My app", template: "python-ds" });
    const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, "my-app"));
    expect(ws?.status).toBe("stopped");
    expect(ws?.limits).toEqual({ cpus: 2, memoryMb: 4096, diskGb: 10 });
  });

  it("deletes a user's sessions and workspaces with the user, but keeps audit rows", async () => {
    const [user] = await db.insert(users).values({ email: "b@example.com" }).returning();
    const uid = user!.id;
    await db
      .insert(sessions)
      .values({ sessionToken: "t1", userId: uid, expires: new Date(Date.now() + 1e6) });
    await db
      .insert(workspaces)
      .values({ id: "ws-b", ownerId: uid, name: "B", template: "python-ds" });
    await db.insert(auditLogs).values({ userId: uid, action: "auth.sign_in" });

    await db.delete(users).where(eq(users.id, uid));

    expect(await db.select().from(sessions)).toHaveLength(0);
    expect(await db.select().from(workspaces)).toHaveLength(0);
    const audit = await db.select().from(auditLogs);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.userId).toBeNull();
  });

  it("rejects duplicate emails", async () => {
    await db.insert(users).values({ email: "c@example.com" });
    await expect(db.insert(users).values({ email: "c@example.com" })).rejects.toThrow();
  });
});
