import { and, eq } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { recordAudit } from "@/lib/auth/audit";
import { clearLabCookie, clearLabUiCookie } from "@/lib/auth/lab-session";
import { publicUrl } from "@/lib/auth/qr-env";
import { getDb } from "@/lib/db/client";
import { sessions, workspaces } from "@/lib/db/schema";
import { isSameOrigin } from "@/lib/http/api";
import { workspaceService } from "@/lib/workspaces/env";

export const dynamic = "force-dynamic";

/**
 * Lab-mode sign-out: revoke this session, stop the user's Lab-mode workspaces, and tell the
 * browser to wipe everything for this site (Clear-Site-Data). The page also clears Cache Storage,
 * IndexedDB and the service worker itself, for browsers that ignore the header.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req, publicUrl()))
    return Response.json({ error: "cross_origin" }, { status: 403 });
  const session = await auth();
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Clear-Site-Data": '"cache", "cookies", "storage"',
  });
  for (const secure of [true, false]) {
    headers.append("Set-Cookie", clearLabCookie(secure));
    headers.append("Set-Cookie", clearLabUiCookie(secure));
  }
  if (!session?.lab) return Response.json({ ok: true, lab: false }, { headers });

  const db = getDb();
  await db.delete(sessions).where(eq(sessions.sessionToken, session.sessionToken));
  await recordAudit(db, { userId: session.user.id, action: "auth.lab_sign_out" });
  const running = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.ownerId, session.user.id),
        eq(workspaces.labMode, true),
        eq(workspaces.status, "running"),
      ),
    );
  // Stopping takes a few seconds per workspace (recap, unmount); don't make the user wait.
  void Promise.allSettled(running.map((w) => workspaceService().stop(session.user.id, w.id)));
  return Response.json({ ok: true, lab: true, stopping: running.length }, { headers });
}
