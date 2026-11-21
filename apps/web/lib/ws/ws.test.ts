import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/client";
import { sessions, users, workspaces } from "../db/schema";
import { createTestDb } from "../db/test-db";
import { AccessChecker, CACHE_TTL_MS } from "./access";
import { handleClaim, handleOpen, handleWsAuth, type WsEnv } from "./handlers";
import { signWsToken, verifyWsToken, workspaceIdFromPath, WS_TOKEN_TTL_S } from "./token";

const SECRET = "test-secret-0123456789abcdef";
const env: WsEnv = { secret: SECRET, workspaceUrl: "https://ws.pocketdesk.localhost" };

describe("workspace token", () => {
  const t = signWsToken({ workspaceId: "my-app", userId: "u1", port: 8080 }, SECRET, 1_000);

  it("round-trips and expires after the TTL", () => {
    expect(verifyWsToken(t, SECRET, 1_001)).toMatchObject({ w: "my-app", u: "u1", p: 8080 });
    expect(verifyWsToken(t, SECRET, 1_000 + WS_TOKEN_TTL_S)).toBeNull();
  });

  it("rejects tampering, wrong secrets and junk", () => {
    const [body, sig] = t.split(".");
    const forged = Buffer.from(
      JSON.stringify({ w: "other-ws", u: "u1", p: 8080, iat: 1000, exp: 9e9 }),
    ).toString("base64url");
    expect(verifyWsToken(`${forged}.${sig}`, SECRET, 1_001)).toBeNull();
    expect(verifyWsToken(`${body}.${sig}x`, SECRET, 1_001)).toBeNull();
    expect(verifyWsToken(t, "another-secret-0123456789", 1_001)).toBeNull();
    for (const junk of [undefined, "", "a.b.c", "x".repeat(5000), "abc"]) {
      expect(verifyWsToken(junk, SECRET, 1_001)).toBeNull();
    }
  });

  it("refuses to work without a real secret", () => {
    expect(() => signWsToken({ workspaceId: "my-app", userId: "u", port: 1 }, "")).toThrow();
  });
});

describe("workspaceIdFromPath", () => {
  it("extracts only valid ids", () => {
    expect(workspaceIdFromPath("/ws/my-app/static/x.js?y=1")).toBe("my-app");
    expect(workspaceIdFromPath("/ws/my-app")).toBe("my-app");
    for (const bad of ["/ws/../etc/", "/ws/My_App/", "/api/ws-auth", "/wsx/my-app/", null]) {
      expect(workspaceIdFromPath(bad)).toBeNull();
    }
  });
});

describe("open, claim and ws-auth", () => {
  let db: Db;
  let close: () => Promise<void>;
  let alice: string;
  let bob: string;

  beforeEach(async () => {
    ({ db, close } = await createTestDb());
    const [a] = await db.insert(users).values({ email: "alice@example.com" }).returning();
    const [b] = await db.insert(users).values({ email: "bob@example.com" }).returning();
    alice = a!.id;
    bob = b!.id;
    const future = new Date(Date.now() + 3_600_000);
    await db.insert(sessions).values([
      { sessionToken: "sa", userId: alice, expires: future },
      { sessionToken: "sb", userId: bob, expires: future },
    ]);
    await db.insert(workspaces).values([
      { id: "alice-ws", ownerId: alice, name: "A", template: "python-ds", status: "running" },
      { id: "alice-off", ownerId: alice, name: "A2", template: "python-ds", status: "stopped" },
    ]);
  });
  afterEach(async () => close());

  const claimToken = (location: string) => new URL(location).searchParams.get("t");
  const cookieFrom = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;
  const authHeaders = (uri: string, cookie?: string) =>
    new Headers({ "x-forwarded-uri": uri, ...(cookie ? { cookie } : {}) });

  it("lets the owner in and points Caddy at the right container", async () => {
    const open = await handleOpen(db, env, alice, "alice-ws");
    expect(open.status).toBe(303);
    const location = open.headers.get("location")!;
    expect(location.startsWith("https://ws.pocketdesk.localhost/pd-claim?t=")).toBe(true);

    const claim = handleClaim(env, claimToken(location));
    expect(claim.status).toBe(303);
    expect(claim.headers.get("location")).toBe("/ws/alice-ws/");
    const setCookie = claim.headers.get("set-cookie")!;
    expect(setCookie).toContain("Path=/ws/alice-ws/");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");

    const ok = await handleWsAuth(
      new AccessChecker(db),
      env,
      authHeaders("/ws/alice-ws/index.html", cookieFrom(claim)),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("x-pocketdesk-upstream")).toBe("pd-ws-alice-ws:8080");
  });

  it("hands off with the template's UI port (desktop = 6901)", async () => {
    const withPorts: WsEnv = {
      ...env,
      uiPortFor: async (t) => (t === "python-ds" ? 6901 : undefined),
    };
    const open = await handleOpen(db, withPorts, alice, "alice-ws");
    const token = new URL(open.headers.get("location")!).searchParams.get("t")!;
    expect(verifyWsToken(token, SECRET)?.p).toBe(6901);
  });

  it("refuses to open someone else's, a missing, or a stopped workspace", async () => {
    expect((await handleOpen(db, env, bob, "alice-ws")).status).toBe(404);
    expect((await handleOpen(db, env, alice, "nope-ws")).status).toBe(404);
    expect((await handleOpen(db, env, alice, "../etc")).status).toBe(404);
    expect((await handleOpen(db, env, alice, "alice-off")).status).toBe(409);
    expect((await handleOpen(db, env, undefined, "alice-ws")).status).toBe(401);
    // A Lab-mode session only opens workspaces that were started in Lab mode.
    expect((await handleOpen(db, env, alice, "alice-ws", true)).status).toBe(409);
  });

  it("blocks requests with no cookie, a cookie for another workspace, or a forged token", async () => {
    const access = new AccessChecker(db);
    expect((await handleWsAuth(access, env, authHeaders("/ws/alice-ws/"))).status).toBe(401);

    const other = signWsToken({ workspaceId: "alice-off", userId: alice, port: 8080 }, SECRET);
    expect(
      (await handleWsAuth(access, env, authHeaders("/ws/alice-ws/", `pdws=${other}`))).status,
    ).toBe(401);

    const forged = signWsToken({ workspaceId: "alice-ws", userId: bob, port: 8080 }, SECRET);
    expect(
      (await handleWsAuth(access, env, authHeaders("/ws/alice-ws/", `pdws=${forged}`))).status,
    ).toBe(403);

    const wrongKey = signWsToken(
      { workspaceId: "alice-ws", userId: alice, port: 8080 },
      "attacker-secret-0123456789",
    );
    expect(
      (await handleWsAuth(access, env, authHeaders("/ws/alice-ws/", `pdws=${wrongKey}`))).status,
    ).toBe(401);

    expect((await handleWsAuth(access, env, authHeaders("/api/other"))).status).toBe(404);
  });

  it("rejects a stale claim link", () => {
    const old = signWsToken(
      { workspaceId: "alice-ws", userId: alice, port: 8080 },
      SECRET,
      Math.floor(Date.now() / 1000) - 120,
    );
    expect(handleClaim(env, old).status).toBe(401);
    expect(handleClaim(env, null).status).toBe(401);
  });

  it("cuts access after logout once the short cache expires", async () => {
    let now = Date.now();
    const access = new AccessChecker(db, () => now);
    const token = signWsToken({ workspaceId: "alice-ws", userId: alice, port: 8080 }, SECRET);
    const h = authHeaders("/ws/alice-ws/", `pdws=${token}`);

    expect((await handleWsAuth(access, env, h)).status).toBe(200);
    await db.delete(sessions); // logout revokes every session
    expect((await handleWsAuth(access, env, h)).status).toBe(200); // still cached
    now += CACHE_TTL_MS + 1;
    expect((await handleWsAuth(access, env, h)).status).toBe(403);
  });

  it("cuts access when the workspace stops", async () => {
    let now = Date.now();
    const access = new AccessChecker(db, () => now);
    expect(await access.canAccess(alice, "alice-ws")).toBe(true);
    await db.update(workspaces).set({ status: "stopped" });
    now += CACHE_TTL_MS + 1;
    expect(await access.canAccess(alice, "alice-ws")).toBe(false);
  });
});
