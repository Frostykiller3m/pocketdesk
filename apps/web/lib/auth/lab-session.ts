import { randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import type { Db } from "../db/client";
import { sessions, users } from "../db/schema";

/**
 * Lab-mode sessions (QR sign-in on a shared computer) use their own cookie, separate from Auth.js:
 * Auth.js re-sets its cookie with an expiry when it extends a session, and a Lab cookie must stay
 * session-only (gone when the browser closes) and must never be extended.
 */
export const LAB_COOKIES = ["__Host-pd-lab", "pd-lab"] as const;
export const labCookieName = (secure: boolean) => (secure ? LAB_COOKIES[0] : LAB_COOKIES[1]);

/**
 * Non-HttpOnly companion cookie: only a UI hint (skip the service worker, IndexedDB, push and the
 * install prompt). Never used for auth.
 */
export const LAB_UI_COOKIE = "pd-lab-ui";
export const labUiCookie = (secure: boolean) =>
  `${LAB_UI_COOKIE}=1; Path=/; SameSite=Lax${secure ? "; Secure" : ""}`;
export const clearLabUiCookie = (secure: boolean) =>
  `${LAB_UI_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;

/** Set by the login form when "shared computer" is ticked; read once by /api/lab/convert. */
export const LAB_WANT_COOKIE = "pd-lab-want";

export const LAB_SESSION_MS = 8 * 60 * 60_000; // matches the 8 h workspace cap

export async function createLabSession(db: Db, userId: string, now = new Date()) {
  const sessionToken = randomBytes(32).toString("base64url");
  const expires = new Date(now.getTime() + LAB_SESSION_MS);
  await db.insert(sessions).values({ sessionToken, userId, expires, lab: true });
  return { sessionToken, expires };
}

/** Session-only: no Expires / Max-Age on purpose. */
export function labCookie(token: string, secure: boolean): string {
  return `${labCookieName(secure)}=${token}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}
export function clearLabCookie(secure: boolean): string {
  return `${labCookieName(secure)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

export interface LabSession {
  user: { id: string; email: string | null; name: string | null };
  expires: string;
  lab: true;
  sessionToken: string;
}

export async function labSession(
  db: Db,
  token: string | undefined,
  now = new Date(),
): Promise<LabSession | null> {
  if (!token || token.length > 100) return null;
  const [row] = await db
    .select({
      userId: sessions.userId,
      expires: sessions.expires,
      email: users.email,
      name: users.name,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(eq(sessions.sessionToken, token), eq(sessions.lab, true), gt(sessions.expires, now)),
    );
  if (!row) return null;
  return {
    user: { id: row.userId, email: row.email, name: row.name },
    expires: row.expires.toISOString(),
    lab: true,
    sessionToken: token,
  };
}
