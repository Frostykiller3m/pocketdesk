import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../auth/audit";
import type { Db } from "../db/client";
import { users, wipeCertificates, workspaces } from "../db/schema";
import { ServiceError, type WorkspaceService } from "../workspaces/service";
import type { BurnReport, WorkerApi } from "../workspaces/worker-client";
import type { RecapService } from "../recap/recap";
import type { Vault } from "../vault/vault";
import { sealCertificate } from "./certificate";

export const BURN_EVERYTHING_PHRASE = "burn everything";

export const BurnWorkspaceInput = z.object({ confirm: z.string() });
export const BurnEverythingInput = z.object({
  confirm: z.string(),
  fullPasses: z.number().int().min(0).max(3).default(0),
});

type Step = { at: string; action: string; result: string };

export class BurnService {
  constructor(
    private readonly db: Db,
    private readonly worker: WorkerApi,
    private readonly workspaces: WorkspaceService,
    private readonly secret: string,
    private readonly now: () => Date = () => new Date(),
    private readonly vault?: Vault,
    private readonly recaps?: RecapService,
  ) {}

  private async issue(
    userId: string,
    kind: "workspace" | "everything",
    body: Record<string, unknown>,
  ) {
    const full = { version: 1, issuer: "Pocketdesk", kind, userId, ...body };
    const seal = sealCertificate(full, this.secret);
    const [row] = await this.db
      .insert(wipeCertificates)
      .values({ userId, kind, body: full, ...seal })
      .returning();
    return row!;
  }

  /**
   * Burn one workspace: stop it (which destroys its encrypted /scratch, if any) and delete it.
   * The home folder is shared by all of the user's workspaces, so it is left alone here.
   */
  async burnWorkspace(userId: string, id: string, input: unknown) {
    const parsed = BurnWorkspaceInput.safeParse(input);
    const list = await this.workspaces.list(userId);
    const w = list.find((x) => x.id === id);
    if (!w) throw new ServiceError("not_found", "Workspace not found");
    if (!parsed.success || parsed.data.confirm.trim() !== w.name) {
      throw new ServiceError("invalid", "Type the workspace name exactly to confirm");
    }
    const startedAt = this.now().toISOString();
    const steps: Step[] = [];
    if (w.status !== "stopped") {
      await this.workspaces.stop(userId, id);
      steps.push({
        at: this.now().toISOString(),
        action: "stop",
        result: "container, network and session scratch removed",
      });
    }
    await this.workspaces.delete(userId, id);
    await this.recaps?.deleteFor(userId, id);
    steps.push({
      at: this.now().toISOString(),
      action: "delete",
      result: "workspace record removed",
    });
    await recordAudit(this.db, { userId, action: "workspace.burned", target: id });
    return this.issue(userId, "workspace", {
      target: { workspaces: [{ id: w.id, name: w.name, template: w.template }] },
      steps,
      home: null,
      homeKeyDestroyed: false,
      note: "Your home folder is shared by all your workspaces and was not touched. Use Burn everything to destroy it.",
      startedAt,
      finishedAt: this.now().toISOString(),
    });
  }

  /**
   * Burn everything: stop every workspace, destroy the home key (crypto-shredding: from this
   * moment the encrypted home is unreadable), have the worker erase key slots / overwrite / delete
   * the home, then delete every workspace record.
   */
  async burnEverything(userId: string, input: unknown) {
    const parsed = BurnEverythingInput.safeParse(input);
    if (!parsed.success || parsed.data.confirm.trim().toLowerCase() !== BURN_EVERYTHING_PHRASE) {
      throw new ServiceError("invalid", `Type "${BURN_EVERYTHING_PHRASE}" to confirm`);
    }
    const startedAt = this.now().toISOString();
    const steps: Step[] = [];
    const list = await this.workspaces.list(userId);

    for (const w of list) {
      if (w.status !== "stopped") {
        await this.workspaces.stop(userId, w.id);
        steps.push({
          at: this.now().toISOString(),
          action: "stop",
          result: `${w.id} stopped (session scratch destroyed)`,
        });
      }
    }

    // 1. Crypto-shred first. Even if anything below fails, the data can no longer be decrypted.
    const [had] = await this.db
      .select({ k: users.homeKeyWrapped })
      .from(users)
      .where(eq(users.id, userId));
    await this.db.update(users).set({ homeKeyWrapped: null }).where(eq(users.id, userId));
    steps.push({
      at: this.now().toISOString(),
      action: "destroy home key",
      result: had?.k ? "wrapped home key deleted from the database" : "no home key existed",
    });

    // 2. Destroy the container file itself.
    let home: BurnReport;
    try {
      home = await this.worker.burnHome(userId, parsed.data.fullPasses);
    } catch {
      await recordAudit(this.db, { userId, action: "home.burn_failed" });
      throw new ServiceError(
        "worker_failed",
        "Your home key is already destroyed, so the data can't be read, but deleting the file failed. Try again.",
      );
    }
    steps.push({ at: this.now().toISOString(), action: "destroy home", result: home.method });

    // 3. Vault secrets and session recaps go too.
    if (this.recaps) {
      const n = await this.recaps.deleteAll(userId);
      steps.push({
        at: this.now().toISOString(),
        action: "delete recaps",
        result: `${n} session recap(s) deleted`,
      });
    }
    if (this.vault) {
      const n = await this.vault.removeAll(userId);
      steps.push({
        at: this.now().toISOString(),
        action: "delete secrets",
        result: `${n} vault secret(s) deleted`,
      });
    }

    // 4. Remove the workspace records.
    for (const w of list)
      await this.db
        .delete(workspaces)
        .where(and(eq(workspaces.id, w.id), eq(workspaces.ownerId, userId)));
    steps.push({
      at: this.now().toISOString(),
      action: "delete",
      result: `${list.length} workspace record(s) removed`,
    });

    await recordAudit(this.db, {
      userId,
      action: "home.burned",
      meta: { storage: home.storage, fullPasses: home.fullPasses },
    });
    return this.issue(userId, "everything", {
      target: { workspaces: list.map((w) => ({ id: w.id, name: w.name, template: w.template })) },
      steps,
      home,
      homeKeyDestroyed: true,
      note:
        home.storage === "luks"
          ? "The home key and every LUKS key slot were destroyed; the encrypted data can no longer be decrypted by anyone."
          : "This server uses development storage that is not encrypted at rest; the volume was deleted but may be recoverable from disk.",
      startedAt,
      finishedAt: this.now().toISOString(),
    });
  }

  async list(userId: string) {
    return this.db
      .select()
      .from(wipeCertificates)
      .where(eq(wipeCertificates.userId, userId))
      .orderBy(desc(wipeCertificates.createdAt));
  }

  async get(userId: string, id: string) {
    const [row] = await this.db
      .select()
      .from(wipeCertificates)
      .where(and(eq(wipeCertificates.id, id), eq(wipeCertificates.userId, userId)))
      .limit(1);
    if (!row) throw new ServiceError("not_found", "Certificate not found");
    return row;
  }
}

export function certificateView(c: typeof wipeCertificates.$inferSelect) {
  return {
    id: c.id,
    kind: c.kind,
    createdAt: c.createdAt.toISOString(),
    sha256: c.sha256,
    body: c.body,
  };
}
