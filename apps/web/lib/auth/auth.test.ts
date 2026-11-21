import type { Adapter, AdapterSession } from "next-auth/adapters";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../db/client";
import { auditLogs, sessions } from "../db/schema";
import { createTestDb } from "../db/test-db";
import { revokeAllSessions } from "./audit";
import { buildAuthConfig } from "./config";
import { emailSignInEnabled, sendVerificationRequest } from "./email";

let db: Db;
let close: () => Promise<void>;
const devEnv = { NODE_ENV: "test", GITHUB_ID: "id", GITHUB_SECRET: "secret" } as NodeJS.ProcessEnv;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
});
afterEach(async () => close());

async function makeUserWithSessions(adapter: Adapter, email: string, count: number) {
  const user = await adapter.createUser!({ id: crypto.randomUUID(), email, emailVerified: null });
  const created: AdapterSession[] = [];
  for (let i = 0; i < count; i++) {
    created.push(
      await adapter.createSession!({
        sessionToken: `${email}-${i}`,
        userId: user.id,
        expires: new Date(Date.now() + 60_000),
      }),
    );
  }
  return { user, sessions: created };
}

describe("auth config", () => {
  it("uses database sessions so logout can be enforced server-side", () => {
    const config = buildAuthConfig(db, devEnv);
    expect(config.session?.strategy).toBe("database");
    expect(config.session?.maxAge).toBe(8 * 60 * 60);
  });

  it("enables GitHub only when configured, and email outside production", () => {
    const ids = (env: NodeJS.ProcessEnv) =>
      buildAuthConfig(db, env).providers.map((p) => (typeof p === "function" ? p().id : p.id));
    expect(ids(devEnv)).toEqual(["github", "email"]);
    expect(ids({ NODE_ENV: "test" } as NodeJS.ProcessEnv)).toEqual(["email"]);
    expect(ids({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toEqual([]);
  });

  it("adds the user id to the session", async () => {
    const config = buildAuthConfig(db, devEnv);
    const out = await config.callbacks!.session!({
      session: { user: { email: "x@example.com" }, expires: "" },
      user: { id: "u-1", email: "x@example.com", emailVerified: null },
    } as never);
    expect((out as { user: { id: string } }).user.id).toBe("u-1");
  });
});

describe("sign out", () => {
  it("revokes every session of that user and none of anyone else's", async () => {
    const config = buildAuthConfig(db, devEnv);
    const adapter = config.adapter!;
    const alice = await makeUserWithSessions(adapter, "alice@example.com", 3);
    const bob = await makeUserWithSessions(adapter, "bob@example.com", 1);

    await config.events!.signOut!({ session: alice.sessions[0]! } as never);

    for (const s of alice.sessions) {
      expect(await adapter.getSessionAndUser!(s.sessionToken)).toBeNull();
    }
    expect(await adapter.getSessionAndUser!(bob.sessions[0]!.sessionToken)).not.toBeNull();

    const actions = (await db.select().from(auditLogs)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["auth.sign_out", "auth.sessions_revoked"]));
  });

  it("audits sign-ins and new users", async () => {
    const config = buildAuthConfig(db, devEnv);
    const user = await config.adapter!.createUser!({
      id: crypto.randomUUID(),
      email: "dave@example.com",
      emailVerified: null,
    });
    await config.events!.createUser!({ user } as never);
    await config.events!.signIn!({ user, account: { provider: "github" } } as never);
    const rows = await db.select().from(auditLogs);
    expect(rows.map((r) => r.action)).toEqual(["auth.user_created", "auth.sign_in"]);
    expect(rows[1]?.meta).toEqual({ provider: "github" });
  });

  it("revokeAllSessions reports how many were removed", async () => {
    const adapter = buildAuthConfig(db, devEnv).adapter!;
    const { user } = await makeUserWithSessions(adapter, "carol@example.com", 2);
    expect(await revokeAllSessions(db, user.id)).toBe(2);
    expect(await db.select().from(sessions)).toHaveLength(0);
  });
});

describe("magic link delivery", () => {
  it("prints the link in dev", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await sendVerificationRequest(
      { identifier: "d@example.com", url: "https://x/verify?token=abc" },
      { NODE_ENV: "development" } as NodeJS.ProcessEnv,
    );
    expect(warn.mock.calls[0]?.[0]).toContain("https://x/verify?token=abc");
    warn.mockRestore();
  });

  it("is disabled in production unless explicitly allowed", async () => {
    const prod = { NODE_ENV: "production" } as NodeJS.ProcessEnv;
    expect(emailSignInEnabled(prod)).toBe(false);
    await expect(
      sendVerificationRequest({ identifier: "e@example.com", url: "https://x" }, prod),
    ).rejects.toThrow();
    expect(emailSignInEnabled({ ...prod, EMAIL_DEV_LOG: "1" })).toBe(true);
  });
});
