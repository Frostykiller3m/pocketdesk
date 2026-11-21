import { and, asc, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { checkCommands, EnvironmentConfig, WorkspaceId } from "@pocketdesk/core";
import { parseRepoUrl } from "../repo/read-repo";
import { recordAudit } from "../auth/audit";
import type { Db } from "../db/client";
import { workspaces } from "../db/schema";
import type { WorkerApi } from "./worker-client";

export const MAX_WORKSPACES_PER_USER = 5;

export const CreateInput = z.object({
  name: z.string().trim().min(1).max(40),
  template: z.string().regex(/^[a-z0-9-]+$/),
  /** Created from a GitHub repo with a config the user reviewed (possibly edited). */
  repo: z
    .object({
      url: z.string().max(300),
      sha: z.string().regex(/^[0-9a-f]{40}$/),
      config: EnvironmentConfig,
      /** The user saw the flagged commands and chose to keep them. */
      acknowledgeFlags: z.boolean().default(false),
    })
    .optional(),
});

export class ServiceError extends Error {
  constructor(
    readonly code: "not_found" | "invalid" | "limit" | "conflict" | "worker_failed",
    message: string,
  ) {
    super(message);
  }
}

export type WorkspaceRow = typeof workspaces.$inferSelect;

/** Public shape sent to the browser (no internal fields). */
export function toView(w: WorkspaceRow) {
  return {
    id: w.id,
    name: w.name,
    template: w.template,
    status: w.status,
    createdAt: w.createdAt.toISOString(),
    startedAt: w.startedAt?.toISOString() ?? null,
    lastUsedAt: w.lastUsedAt?.toISOString() ?? null,
    lastError: w.lastError,
    repoUrl: w.repoUrl,
    hasConfig: w.config !== null,
  };
}
export type WorkspaceView = ReturnType<typeof toView>;

/** "My Data App!" -> "my-data-app-x7k2" (always passes WorkspaceId). */
export function makeWorkspaceId(name: string, rand = () => randomBytes(3).toString("hex")): string {
  const slug =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30) || "ws";
  const id = `${/^[a-z0-9]/.test(slug) ? slug : `ws-${slug}`}-${rand()}`;
  return WorkspaceId.parse(id);
}

export class WorkspaceService {
  constructor(
    private readonly db: Db,
    private readonly worker: WorkerApi,
    private readonly now: () => Date = () => new Date(),
    /** Returns the user's home key; the service zeroes it after sending. */
    private readonly homeKeyFor?: (userId: string) => Promise<Buffer>,
    /** Returns the user's decrypted vault secrets, sent to the worker only on start. */
    private readonly secretsFor?: (userId: string) => Promise<Record<string, string>>,
  ) {}

  async list(userId: string): Promise<WorkspaceRow[]> {
    return this.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.ownerId, userId))
      .orderBy(asc(workspaces.createdAt));
  }

  private async owned(userId: string, id: string): Promise<WorkspaceRow> {
    if (!WorkspaceId.safeParse(id).success)
      throw new ServiceError("not_found", "Workspace not found");
    const [w] = await this.db
      .select()
      .from(workspaces)
      .where(and(eq(workspaces.id, id), eq(workspaces.ownerId, userId)))
      .limit(1);
    if (!w) throw new ServiceError("not_found", "Workspace not found");
    return w;
  }

  async create(userId: string, input: unknown): Promise<WorkspaceRow> {
    const parsed = CreateInput.safeParse(input);
    if (!parsed.success) throw new ServiceError("invalid", "Name, template or config is invalid");
    const repo = parsed.data.repo;
    if (repo) {
      parseRepoUrl(repo.url); // throws a ServiceError if it isn't a github.com repo URL
      if (repo.config.template !== parsed.data.template) {
        throw new ServiceError(
          "invalid",
          "The config's template doesn't match the chosen template",
        );
      }
      const commands = [
        ...repo.config.setupCommands,
        ...(repo.config.startCommand ? [repo.config.startCommand] : []),
      ];
      const flagged = checkCommands(commands).filter((c) => c.flags.length > 0);
      if (flagged.length > 0 && !repo.acknowledgeFlags) {
        throw new ServiceError(
          "invalid",
          `Review the ${flagged.length} flagged command(s) before creating this workspace`,
        );
      }
    }
    const templates = await this.worker.templates();
    if (!templates.some((t) => t.name === parsed.data.template)) {
      throw new ServiceError("invalid", "Unknown template");
    }
    if ((await this.list(userId)).length >= MAX_WORKSPACES_PER_USER) {
      throw new ServiceError("limit", `You can have up to ${MAX_WORKSPACES_PER_USER} workspaces`);
    }
    const [row] = await this.db
      .insert(workspaces)
      .values({
        id: makeWorkspaceId(parsed.data.name),
        ownerId: userId,
        name: parsed.data.name,
        template: parsed.data.template,
        status: "stopped",
        ...(repo
          ? {
              repoUrl: repo.url,
              repoSha: repo.sha,
              config: repo.config,
              configApprovedAt: this.now(),
            }
          : {}),
      })
      .returning();
    await recordAudit(this.db, { userId, action: "workspace.created", target: row!.id });
    return row!;
  }

  async start(userId: string, id: string): Promise<WorkspaceRow> {
    const w = await this.owned(userId, id);
    if (w.status === "running" || w.status === "starting") return w;
    if (w.status === "stopping" || w.status === "burning") {
      throw new ServiceError("conflict", "Workspace is busy, try again in a moment");
    }
    await this.setStatus(id, { status: "starting", lastError: null });
    let key: Buffer | undefined;
    try {
      key = this.homeKeyFor ? await this.homeKeyFor(userId) : undefined;
      const secrets = this.secretsFor ? await this.secretsFor(userId) : {};
      await this.worker.start(id, {
        ownerId: userId,
        template: w.template,
        ...(key ? { homeKey: key.toString("base64") } : {}),
        ...(Object.keys(secrets).length ? { secrets } : {}),
      });
    } catch (err) {
      console.error(`[pocketdesk] start ${id} failed:`, (err as Error).message);
      await this.setStatus(id, { status: "error", lastError: "Could not start the workspace" });
      await recordAudit(this.db, { userId, action: "workspace.start_failed", target: id });
      throw new ServiceError("worker_failed", "Could not start the workspace");
    } finally {
      key?.fill(0);
    }
    const now = this.now();
    const row = await this.setStatus(id, { status: "running", startedAt: now, lastUsedAt: now });
    await recordAudit(this.db, { userId, action: "workspace.started", target: id });
    return row;
  }

  async stop(
    userId: string,
    id: string,
    reason:
      | "workspace.stopped"
      | "workspace.idle_stopped"
      | "workspace.max_runtime_stopped" = "workspace.stopped",
  ): Promise<WorkspaceRow> {
    const w = await this.owned(userId, id);
    if (w.status === "stopped") return w;
    await this.setStatus(id, { status: "stopping" });
    try {
      await this.worker.stop(id);
    } catch {
      await this.setStatus(id, { status: "error", lastError: "Could not stop the workspace" });
      throw new ServiceError("worker_failed", "Could not stop the workspace");
    }
    const row = await this.setStatus(id, { status: "stopped", startedAt: null });
    await recordAudit(this.db, { userId, action: reason, target: id });
    return row;
  }

  /** Stops the container (if any) and deletes the record. Home data is wiped in M2 ("Burn"). */
  async delete(userId: string, id: string): Promise<void> {
    const w = await this.owned(userId, id);
    if (w.status !== "stopped") await this.stop(userId, id);
    await this.db.delete(workspaces).where(eq(workspaces.id, id));
    await recordAudit(this.db, { userId, action: "workspace.deleted", target: id });
  }

  /** Make the DB agree with Docker when the container vanished (crash, host reboot). */
  async reconcile(userId: string, id: string): Promise<WorkspaceRow> {
    const w = await this.owned(userId, id);
    if (w.status !== "running") return w;
    const state = await this.worker.status(id).catch(() => null);
    if (state === "running" || state === null) return w;
    return this.setStatus(id, { status: "stopped", startedAt: null });
  }

  private async setStatus(
    id: string,
    patch: Partial<typeof workspaces.$inferInsert>,
  ): Promise<WorkspaceRow> {
    const [row] = await this.db
      .update(workspaces)
      .set(patch)
      .where(eq(workspaces.id, id))
      .returning();
    return row!;
  }
}
