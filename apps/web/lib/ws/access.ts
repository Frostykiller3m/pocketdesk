import { and, eq, gt } from "drizzle-orm";
import type { Db } from "../db/client";
import { sessions, workspaces } from "../db/schema";

/**
 * Is this user still signed in somewhere, and do they own this running workspace?
 * Called on every proxied workspace request, so results are cached briefly. Logout revokes all
 * sessions, so workspace access ends within CACHE_TTL_MS.
 */
export const CACHE_TTL_MS = 15_000;

export class AccessChecker {
  private cache = new Map<string, { ok: boolean; at: number }>();

  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  async canAccess(userId: string, workspaceId: string): Promise<boolean> {
    const key = `${userId}\u0000${workspaceId}`;
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < CACHE_TTL_MS) return hit.ok;

    const [session] = await this.db
      .select({ token: sessions.sessionToken })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), gt(sessions.expires, new Date(this.now()))))
      .limit(1);
    let ok = false;
    if (session) {
      const [ws] = await this.db
        .select({ status: workspaces.status })
        .from(workspaces)
        .where(and(eq(workspaces.id, workspaceId), eq(workspaces.ownerId, userId)))
        .limit(1);
      ok = ws?.status === "running";
    }
    if (this.cache.size > 10_000) this.cache.clear();
    this.cache.set(key, { ok, at: this.now() });
    return ok;
  }

  /** Drop cached answers for a user (called on logout / workspace stop). */
  forget(userId: string): void {
    for (const k of this.cache.keys()) if (k.startsWith(`${userId}\u0000`)) this.cache.delete(k);
  }
}
