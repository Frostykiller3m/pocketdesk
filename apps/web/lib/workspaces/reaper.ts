import { and, eq, isNotNull, lt, or } from "drizzle-orm";
import type { Db } from "../db/client";
import { workspaces } from "../db/schema";
import type { WorkspaceService } from "./service";

export interface ReaperLimits {
  idleMs: number;
  maxRuntimeMs: number;
}

export const DEFAULT_LIMITS: ReaperLimits = {
  idleMs: 30 * 60_000,
  maxRuntimeMs: 8 * 60 * 60_000,
};

/**
 * Stops running workspaces that are idle (no proxied request for idleMs) or have run longer
 * than maxRuntimeMs. Returns what it stopped. Safe to run on a timer.
 */
export async function reap(
  db: Db,
  service: WorkspaceService,
  now: Date,
  limits: ReaperLimits = DEFAULT_LIMITS,
): Promise<{ id: string; reason: "idle" | "max_runtime" }[]> {
  const idleBefore = new Date(now.getTime() - limits.idleMs);
  const startedBefore = new Date(now.getTime() - limits.maxRuntimeMs);
  const due = await db
    .select()
    .from(workspaces)
    .where(
      and(
        eq(workspaces.status, "running"),
        or(
          and(isNotNull(workspaces.startedAt), lt(workspaces.startedAt, startedBefore)),
          and(isNotNull(workspaces.lastUsedAt), lt(workspaces.lastUsedAt, idleBefore)),
        ),
      ),
    );
  const stopped: { id: string; reason: "idle" | "max_runtime" }[] = [];
  for (const w of due) {
    const reason = w.startedAt && w.startedAt < startedBefore ? "max_runtime" : "idle";
    try {
      await service.stop(
        w.ownerId,
        w.id,
        reason === "idle" ? "workspace.idle_stopped" : "workspace.max_runtime_stopped",
      );
      stopped.push({ id: w.id, reason });
    } catch {
      // Left in "error" by stop(); the next run or the user can retry.
    }
  }
  return stopped;
}

/** Records activity for the idle timer, writing at most once per `everyMs` per workspace. */
export class ActivityTracker {
  private last = new Map<string, number>();
  constructor(
    private readonly db: Db,
    private readonly everyMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  async touch(workspaceId: string): Promise<boolean> {
    const t = this.now();
    if (t - (this.last.get(workspaceId) ?? 0) < this.everyMs) return false;
    this.last.set(workspaceId, t);
    if (this.last.size > 10_000) this.last.clear();
    await this.db
      .update(workspaces)
      .set({ lastUsedAt: new Date(t) })
      .where(eq(workspaces.id, workspaceId));
    return true;
  }
}
