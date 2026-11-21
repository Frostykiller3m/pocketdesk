import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/client";
import { auditLogs, qrLogins, sessions, users } from "../db/schema";
import { createTestDb } from "../db/test-db";
import { RateLimiter } from "../http/rate-limit";
import { labCookie, labSession } from "./lab-session";
import { describeDevice, normalizeCode, QR_TTL_MS, QrLoginService } from "./qr";

let db: Db;
let close: () => Promise<void>;
let t: number;
let svc: QrLoginService;
let alice: string;
const device = { browser: "Chrome", os: "Windows", ip: "10.0.0.7" };

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  t = Date.parse("2026-12-01T12:00:00Z");
  svc = new QrLoginService(db, () => new Date(t));
  alice = (await db.insert(users).values({ email: "alice@example.com" }).returning())[0]!.id;
});
afterEach(async () => close());

const actions = async () => (await db.select().from(auditLogs)).map((a) => a.action);

describe("QR sign-in", () => {
  it("happy path: approve on the phone, the lab computer claims a Lab session", async () => {
    const r = await svc.create(device);
    expect(r.id).toMatch(/^[\w-]{22}$/); // 128 bits, base64url
    expect(r.code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    expect(await svc.status(r.id, r.pollSecret)).toBe("pending");
    expect((await svc.describe({ code: r.code })).device).toEqual(device);

    await svc.decide(alice, { id: r.id }, true);
    expect(await svc.status(r.id, r.pollSecret)).toBe("approved");
    t += 2_000;
    const s = await svc.claim(r.id, r.pollSecret);
    expect(s.userId).toBe(alice);
    expect(s.expires.getTime() - t).toBe(8 * 3_600_000);
    const [row] = await db.select().from(sessions);
    expect(row).toMatchObject({ userId: alice, lab: true });
    expect(await actions()).toEqual(["qr.requested", "qr.approved", "qr.claimed"]);
  });

  it("stores only hashes of the request id and poll secret", async () => {
    const r = await svc.create(device);
    const [row] = await db.select().from(qrLogins);
    expect(JSON.stringify(row)).not.toContain(r.id);
    expect(JSON.stringify(row)).not.toContain(r.pollSecret);
  });

  it("works once: a replayed claim gets nothing", async () => {
    const r = await svc.create(device);
    await svc.decide(alice, { id: r.id }, true);
    await svc.claim(r.id, r.pollSecret);
    await expect(svc.claim(r.id, r.pollSecret)).rejects.toMatchObject({ code: "used" });
    await expect(svc.decide(alice, { id: r.id }, true)).rejects.toMatchObject({ code: "used" });
    expect(await db.select().from(sessions)).toHaveLength(1);
    expect(await actions()).toContain("qr.claim_refused");
  });

  it("concurrent claims: exactly one wins", async () => {
    const r = await svc.create(device);
    await svc.decide(alice, { id: r.id }, true);
    const results = await Promise.allSettled([
      svc.claim(r.id, r.pollSecret),
      svc.claim(r.id, r.pollSecret),
    ]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await db.select().from(sessions)).toHaveLength(1);
  });

  it("expires after 5 minutes, for deciding and for claiming", async () => {
    const r = await svc.create(device);
    t += QR_TTL_MS + 1;
    expect(await svc.status(r.id, r.pollSecret)).toBe("expired");
    await expect(svc.decide(alice, { id: r.id }, true)).rejects.toMatchObject({ code: "expired" });

    const r2 = await svc.create(device);
    await svc.decide(alice, { id: r2.id }, true);
    t += QR_TTL_MS + 1;
    await expect(svc.claim(r2.id, r2.pollSecret)).rejects.toMatchObject({ code: "expired" });
  });

  it("denial ends it: no session, can't be approved afterwards", async () => {
    const r = await svc.create(device);
    await svc.decide(alice, { code: r.code }, false);
    expect(await svc.status(r.id, r.pollSecret)).toBe("denied");
    await expect(svc.claim(r.id, r.pollSecret)).rejects.toMatchObject({ code: "denied" });
    await expect(svc.decide(alice, { id: r.id }, true)).rejects.toMatchObject({ code: "used" });
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it("someone who only saw the QR can't poll or claim it", async () => {
    const r = await svc.create(device);
    await svc.decide(alice, { id: r.id }, true);
    await expect(svc.status(r.id, undefined)).rejects.toMatchObject({ code: "forbidden" });
    await expect(svc.claim(r.id, "not-the-secret")).rejects.toMatchObject({ code: "forbidden" });
    // ...and the real lab computer can still finish.
    await expect(svc.claim(r.id, r.pollSecret)).resolves.toBeTruthy();
  });

  it("can't claim before approval", async () => {
    const r = await svc.create(device);
    await expect(svc.claim(r.id, r.pollSecret)).rejects.toMatchObject({ code: "pending" });
  });

  it("unknown ids and codes are not found", async () => {
    await expect(svc.describe({ code: "AAAA-BBBB" })).rejects.toMatchObject({ code: "not_found" });
    await expect(svc.decide(alice, { id: "nope" }, true)).rejects.toMatchObject({
      code: "not_found",
    });
  });
});

describe("Lab sessions", () => {
  it("resolve to the user until they expire, and only if flagged lab", async () => {
    const r = await svc.create(device);
    await svc.decide(alice, { id: r.id }, true);
    const { sessionToken, expires } = await svc.claim(r.id, r.pollSecret);
    const s = await labSession(db, sessionToken, new Date(t));
    expect(s?.user.email).toBe("alice@example.com");
    expect(s?.lab).toBe(true);
    expect(await labSession(db, sessionToken, new Date(expires.getTime() + 1))).toBeNull();
    await db
      .insert(sessions)
      .values({ sessionToken: "normal", userId: alice, expires: new Date(t + 1e6) });
    expect(await labSession(db, "normal", new Date(t))).toBeNull();
  });

  it("the cookie is session-only (no Expires / Max-Age) and host-only when secure", () => {
    const c = labCookie("tok", true);
    expect(c).toMatch(/^__Host-pd-lab=tok; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
    expect(c).not.toMatch(/Expires|Max-Age/i);
  });
});

describe("helpers", () => {
  it("normalizes typed codes", () => {
    expect(normalizeCode("abcd efgh")).toBe("ABCD-EFGH");
    expect(normalizeCode("abcd-efg")).toBeNull();
  });
  it("describes devices from a User-Agent", () => {
    expect(
      describeDevice(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
        "1.2.3.4",
      ),
    ).toEqual({ browser: "Chrome", os: "Windows", ip: "1.2.3.4" });
  });
  it("rate limiter allows N per window", () => {
    let now = 0;
    const rl = new RateLimiter(2, 1000, () => now);
    expect([rl.take("a"), rl.take("a"), rl.take("a"), rl.take("b")]).toEqual([
      true,
      true,
      false,
      true,
    ]);
    now = 1000;
    expect(rl.take("a")).toBe(true);
  });
});
