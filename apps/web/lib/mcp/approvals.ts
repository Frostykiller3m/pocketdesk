import { createHash } from "node:crypto";
import { and, desc, eq, gt } from "drizzle-orm";
import { recordAudit } from "../auth/audit";
import type { Db } from "../db/client";
import { mcpApprovals } from "../db/schema";
import type { PushService } from "../push/push";

export type ApprovalKind = "run_command" | "restore_snapshot";
const TTL_MS = 10 * 60_000;

export const actionHash = (kind: ApprovalKind, workspaceId: string, detail: string, extra = "") =>
  createHash("sha256")
    .update(JSON.stringify([kind, workspaceId, detail, extra]))
    .digest("hex");

/** Approvals decided in the PWA (fallback when the MCP client can't ask the user itself). */
export class ApprovalService {
  constructor(
    private readonly db: Db,
    private readonly push: PushService | null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async request(a: {
    userId: string;
    grantId: string;
    clientName: string;
    workspaceId: string;
    kind: ApprovalKind;
    detail: string;
    reasons: string[];
    hash: string;
  }): Promise<string> {
    const [row] = await this.db
      .insert(mcpApprovals)
      .values({
        ...a,
        actionHash: a.hash,
        createdAt: this.now(),
        expiresAt: new Date(this.now().getTime() + TTL_MS),
      })
      .returning();
    await this.push?.notify(a.userId, "approval", {
      title: `${a.clientName} wants to ${a.kind === "run_command" ? "run a command" : "restore a snapshot"}`,
      body: `In ${a.workspaceId}. Open Pocketdesk to approve or deny.`,
      url: "/dashboard#approvals",
      tag: `approval-${row!.id}`,
    });
    return row!.id;
  }

  async pending(userId: string) {
    return this.db
      .select()
      .from(mcpApprovals)
      .where(
        and(
          eq(mcpApprovals.userId, userId),
          eq(mcpApprovals.status, "pending"),
          gt(mcpApprovals.expiresAt, this.now()),
        ),
      )
      .orderBy(desc(mcpApprovals.createdAt));
  }

  async decide(userId: string, id: string, approve: boolean): Promise<boolean> {
    const updated = await this.db
      .update(mcpApprovals)
      .set({ status: approve ? "approved" : "denied", decidedAt: this.now() })
      .where(
        and(
          eq(mcpApprovals.id, id),
          eq(mcpApprovals.userId, userId),
          eq(mcpApprovals.status, "pending"),
          gt(mcpApprovals.expiresAt, this.now()),
        ),
      )
      .returning();
    if (updated[0])
      await recordAudit(this.db, {
        userId,
        action: approve ? "mcp.approved" : "mcp.denied",
        target: updated[0].kind,
        meta: {
          via: "pwa",
          workspace: updated[0].workspaceId,
          detail: updated[0].detail.slice(0, 200),
        },
      });
    return updated.length > 0;
  }

  async status(userId: string, id: string) {
    const [r] = await this.db
      .select()
      .from(mcpApprovals)
      .where(and(eq(mcpApprovals.id, id), eq(mcpApprovals.userId, userId)));
    if (!r) return "missing" as const;
    if (r.status === "pending" && r.expiresAt <= this.now()) return "expired" as const;
    return r.status;
  }

  /** Use an approval for exactly this action, once. */
  async consume(userId: string, id: string, hash: string): Promise<boolean> {
    const used = await this.db
      .update(mcpApprovals)
      .set({ status: "used" })
      .where(
        and(
          eq(mcpApprovals.id, id),
          eq(mcpApprovals.userId, userId),
          eq(mcpApprovals.status, "approved"),
          eq(mcpApprovals.actionHash, hash),
          gt(mcpApprovals.expiresAt, this.now()),
        ),
      )
      .returning();
    return used.length > 0;
  }

  /** Poll until decided or timeout. */
  async wait(userId: string, id: string, timeoutMs: number, pollMs = 1000) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const s = await this.status(userId, id);
      if (s !== "pending" || Date.now() >= end) return s;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }
}
