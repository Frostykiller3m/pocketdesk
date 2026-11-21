import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import type { Db } from "../db/client";
import { qrLogins, sessions } from "../db/schema";
import { recordAudit } from "./audit";

export const QR_TTL_MS = 5 * 60_000;
export const LAB_SESSION_MS = 8 * 60 * 60_000; // matches the 8 h workspace cap

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const b64url = (n: number) => randomBytes(n).toString("base64url");
// No 0/O/1/I/L: easy to read off a screen and type on a phone.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
function shortCode(): string {
  const bytes = randomBytes(8);
  let c = "";
  for (let i = 0; i < 8; i++) c += ALPHABET[bytes[i]! % ALPHABET.length];
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}
export const normalizeCode = (s: string) => {
  const c = s.toUpperCase().replace(/[^0-9A-Z]/g, "");
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : null;
};

/** Rough, human-readable device description from a User-Agent (for the approval screen). */
export function describeDevice(ua: string | null, ip: string | null) {
  const u = ua ?? "";
  const browser = /Edg\//.test(u)
    ? "Edge"
    : /Firefox\//.test(u)
      ? "Firefox"
      : /Chrome\//.test(u)
        ? "Chrome"
        : /Safari\//.test(u)
          ? "Safari"
          : "a browser";
  const os = /Windows/.test(u)
    ? "Windows"
    : /Android/.test(u)
      ? "Android"
      : /iPhone|iPad/.test(u)
        ? "iOS"
        : /Mac OS X/.test(u)
          ? "macOS"
          : /CrOS/.test(u)
            ? "ChromeOS"
            : /Linux/.test(u)
              ? "Linux"
              : "an unknown OS";
  return { browser, os, ip };
}

export type QrStatus = "pending" | "approved" | "denied" | "consumed" | "expired";

export class QrError extends Error {
  constructor(
    readonly code: "not_found" | "expired" | "used" | "denied" | "forbidden" | "pending",
    message: string,
  ) {
    super(message);
  }
}

export class QrLoginService {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Lab computer: start a request. `id` goes in the QR; `pollSecret` stays in its cookie. */
  async create(device: { browser: string; os: string; ip: string | null }) {
    const id = b64url(16); // 128 bits
    const pollSecret = b64url(32);
    const now = this.now();
    const expiresAt = new Date(now.getTime() + QR_TTL_MS);
    // Opportunistic cleanup of old requests.
    await this.db
      .delete(qrLogins)
      .where(lt(qrLogins.expiresAt, new Date(now.getTime() - 3_600_000)));
    for (let attempt = 0; ; attempt++) {
      const code = shortCode();
      try {
        await this.db.insert(qrLogins).values({
          idHash: sha(id),
          code,
          pollSecretHash: sha(pollSecret),
          device,
          createdAt: now,
          expiresAt,
        });
        await recordAudit(this.db, { action: "qr.requested", meta: { ...device } });
        return { id, code, pollSecret, expiresAt };
      } catch (err) {
        if (attempt >= 3) throw err; // code collision, astronomically unlikely
      }
    }
  }

  private async row(where: { id?: string; code?: string }) {
    const cond = where.id
      ? eq(qrLogins.idHash, sha(where.id))
      : eq(qrLogins.code, where.code ?? "");
    const [r] = await this.db.select().from(qrLogins).where(cond);
    return r;
  }

  private statusOf(r: typeof qrLogins.$inferSelect): QrStatus {
    if (r.status === "pending" && r.expiresAt <= this.now()) return "expired";
    if (r.status === "approved" && r.expiresAt <= this.now()) return "expired";
    return r.status;
  }

  /** Lab computer: poll its own request (needs the poll secret). */
  async status(id: string, pollSecret: string | undefined): Promise<QrStatus> {
    const r = await this.row({ id });
    if (!r) throw new QrError("not_found", "Unknown sign-in request");
    if (!pollSecret || !safeEq(sha(pollSecret), r.pollSecretHash))
      throw new QrError("forbidden", "This sign-in request belongs to another browser");
    return this.statusOf(r);
  }

  /** Phone: what is being approved (by the id from the QR, or the typed code). */
  async describe(by: { id?: string; code?: string }) {
    const r = await this.row(by);
    if (!r) throw new QrError("not_found", "No sign-in request with that code");
    return { device: r.device, createdAt: r.createdAt, status: this.statusOf(r), code: r.code };
  }

  /** Phone (signed in): approve or deny. Only a pending, unexpired request can be decided. */
  async decide(
    userId: string,
    by: { id?: string; code?: string },
    approve: boolean,
  ): Promise<void> {
    const r = await this.row(by);
    if (!r) throw new QrError("not_found", "No sign-in request with that code");
    const st = this.statusOf(r);
    if (st === "expired")
      throw new QrError("expired", "That code expired. Get a new one on the computer.");
    if (st !== "pending") throw new QrError("used", "That code was already used");
    const updated = await this.db
      .update(qrLogins)
      .set({ status: approve ? "approved" : "denied", userId, decidedAt: this.now() })
      .where(and(eq(qrLogins.idHash, r.idHash), eq(qrLogins.status, "pending")))
      .returning();
    if (updated.length === 0) throw new QrError("used", "That code was already used");
    await recordAudit(this.db, {
      userId,
      action: approve ? "qr.approved" : "qr.denied",
      meta: { ...r.device },
    });
  }

  /**
   * Lab computer: exchange an approved request for a Lab-mode session. Works once: the row flips
   * to "consumed" atomically, so a replay gets nothing.
   */
  async claim(
    id: string,
    pollSecret: string | undefined,
  ): Promise<{ sessionToken: string; userId: string; expires: Date }> {
    const r = await this.row({ id });
    if (!r) throw new QrError("not_found", "Unknown sign-in request");
    if (!pollSecret || !safeEq(sha(pollSecret), r.pollSecretHash)) {
      await recordAudit(this.db, { action: "qr.claim_refused", meta: { reason: "poll_secret" } });
      throw new QrError("forbidden", "This sign-in request belongs to another browser");
    }
    const st = this.statusOf(r);
    if (st === "denied") throw new QrError("denied", "Sign-in was denied on the phone");
    if (st === "expired") throw new QrError("expired", "That code expired");
    if (st === "pending") throw new QrError("pending", "Not approved yet");
    if (st === "consumed" || !r.userId) {
      await recordAudit(this.db, {
        userId: r.userId,
        action: "qr.claim_refused",
        meta: { reason: "replay" },
      });
      throw new QrError("used", "That code was already used");
    }
    const flipped = await this.db
      .update(qrLogins)
      .set({ status: "consumed" })
      .where(and(eq(qrLogins.idHash, r.idHash), eq(qrLogins.status, "approved")))
      .returning();
    if (flipped.length === 0) throw new QrError("used", "That code was already used");
    const sessionToken = b64url(32);
    const expires = new Date(this.now().getTime() + LAB_SESSION_MS);
    await this.db.insert(sessions).values({ sessionToken, userId: r.userId, expires, lab: true });
    await recordAudit(this.db, { userId: r.userId, action: "qr.claimed", meta: { ...r.device } });
    return { sessionToken, userId: r.userId, expires };
  }
}

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
