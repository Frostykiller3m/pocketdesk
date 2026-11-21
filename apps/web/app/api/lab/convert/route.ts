import { eq } from "drizzle-orm";
import { recordAudit } from "@/lib/auth/audit";
import { createLabSession, LAB_WANT_COOKIE, labCookie, labUiCookie } from "@/lib/auth/lab-session";
import { publicUrl, readCookie, secureCookies } from "@/lib/auth/qr-env";
import { getDb } from "@/lib/db/client";
import { sessions } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

const AUTHJS = ["__Secure-authjs.session-token", "authjs.session-token"];

/**
 * After a normal sign-in with "shared computer" ticked: swap the fresh Auth.js session for a
 * Lab-mode one (session-only cookie, never extended) and drop the Auth.js cookie.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const nextParam = url.searchParams.get("next") ?? "/dashboard";
  const next = nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : "/dashboard";
  const headers = new Headers({
    "Cache-Control": "no-store",
    Location: new URL(next, publicUrl()).toString(),
  });
  const secure = secureCookies();
  headers.append(
    "Set-Cookie",
    `${LAB_WANT_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`,
  );
  if (readCookie(req, LAB_WANT_COOKIE) !== "1") return new Response(null, { status: 303, headers });

  const db = getDb();
  for (const name of AUTHJS) {
    const token = readCookie(req, name);
    if (!token) continue;
    const [row] = await db.delete(sessions).where(eq(sessions.sessionToken, token)).returning();
    headers.append(
      "Set-Cookie",
      `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${name.startsWith("__Secure-") ? "; Secure" : ""}`,
    );
    if (!row || row.lab || row.expires <= new Date()) continue;
    const lab = await createLabSession(db, row.userId);
    headers.append("Set-Cookie", labCookie(lab.sessionToken, secure));
    headers.append("Set-Cookie", labUiCookie(secure));
    await recordAudit(db, {
      userId: row.userId,
      action: "auth.lab_sign_in",
      meta: { via: "convert" },
    });
  }
  return new Response(null, { status: 303, headers });
}
