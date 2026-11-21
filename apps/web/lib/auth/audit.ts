import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { auditLogs, sessions } from "../db/schema";

export type AuditAction =
  | "auth.sign_in"
  | "auth.sign_out"
  | "auth.sessions_revoked"
  | "auth.user_created"
  | "workspace.created"
  | "workspace.started"
  | "workspace.stopped"
  | "workspace.deleted"
  | "workspace.start_failed"
  | "workspace.idle_stopped"
  | "workspace.max_runtime_stopped"
  | "workspace.burned"
  | "home.burned"
  | "home.burn_failed"
  | "vault.secret_set"
  | "vault.secret_deleted"
  | "repo.proposed"
  | "qr.requested"
  | "qr.approved"
  | "qr.denied"
  | "qr.claimed"
  | "qr.claim_refused"
  | "auth.lab_sign_in"
  | "auth.lab_sign_out"
  | "mcp.authorized"
  | "mcp.revoked"
  | "mcp.call"
  | "mcp.approved"
  | "mcp.denied";

export async function recordAudit(
  db: Db,
  entry: {
    userId?: string | null;
    action: AuditAction;
    target?: string;
    meta?: Record<string, unknown>;
  },
): Promise<void> {
  await db.insert(auditLogs).values({
    userId: entry.userId ?? null,
    action: entry.action,
    target: entry.target,
    meta: entry.meta,
  });
}

/**
 * Logout on Pocketdesk is "sign out everywhere": every session for the user is deleted server-side,
 * so a session cookie left behind on a shared lab PC is useless.
 * (M1-T4 also stops the user's running workspaces here.)
 */
export async function revokeAllSessions(db: Db, userId: string): Promise<number> {
  const deleted = await db
    .delete(sessions)
    .where(eq(sessions.userId, userId))
    .returning({ token: sessions.sessionToken });
  await recordAudit(db, {
    userId,
    action: "auth.sessions_revoked",
    meta: { count: deleted.length },
  });
  return deleted.length;
}
