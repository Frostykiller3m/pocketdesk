import { and, asc, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { checkCommands, EnvironmentConfig, WorkspaceId } from "@pocketdesk/core";
import { parseRepoUrl } from "../repo/read-repo";
import { recordAudit } from "../auth/audit";
import type { Db } from "../db/client";
import { workspaces } from "../db/schema";
import { BuildFailed, type WorkerApi } from "./worker-client";

/** Per user; a public demo can lower it with MAX_WORKSPACES_PER_USER. */
export const MAX_WORKSPACES_PER_USER = Math.max(
  1,
  Number(process.env.MAX_WORKSPACES_PER_USER ?? 5) || 5,
);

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

/**
 * Replace secret values with •••, including the common encodings an agent might print them in
 * (base64, hex, URL-encoded). Exact matches only: a secret split up or transformed some other way
 * isn't caught, which is why secrets never go to agents in the first place.
 */
export function maskSecrets(text: string, secrets: string[]): string {
  const forms = new Set<string>();
  for (const v of secrets) {
    if (v.length < 4) continue;
    forms.add(v);
    if (v.length >= 8) {
      const b64 = Buffer.from(v).toString("base64");
      forms.add(b64);
      forms.add(b64.replace(/=+$/, ""));
      forms.add(Buffer.from(v).toString("base64url"));
      forms.add(Buffer.from(v).toString("hex"));
      forms.add(encodeURIComponent(v));
    }
  }
  // Longest first, so a value inside another's encoding is still replaced cleanly.
  return [...forms]
    .sort((a, b) => b.length - a.length)
    .reduce((acc, f) => acc.split(f).join("•••"), text);
}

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
    labMode: w.labMode,
    lastError: w.lastError,
    repoUrl: w.repoUrl,
    hasConfig: w.config !== null,
    setupStatus: w.setupStatus,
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
  /** Called once when a repo workspace's setup finishes (push notification). */
  onSetupFinished?: (w: WorkspaceRow, state: "done" | "failed") => unknown;

  constructor(
    private readonly db: Db,
    private readonly worker: WorkerApi,
    private readonly now: () => Date = () => new Date(),
    /** Returns the user's home key; the service zeroes it after sending. */
    private readonly homeKeyFor?: (userId: string) => Promise<Buffer>,
    /** Returns the user's decrypted vault secrets, sent to the worker only on start. */
    private readonly secretsFor?: (userId: string) => Promise<Record<string, string>>,
    /** Called just before a running workspace is stopped (recap collection). Errors are ignored. */
    private readonly onStopping?: (userId: string, w: WorkspaceRow) => Promise<void>,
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

  async start(userId: string, id: string, opts: { lab?: boolean } = {}): Promise<WorkspaceRow> {
    const w = await this.owned(userId, id);
    const lab = opts.lab ?? false;
    if ((w.status === "running" || w.status === "starting") && w.labMode !== lab) {
      throw new ServiceError(
        "conflict",
        lab
          ? "It's running from a personal device. Stop it, then start it here for Lab mode."
          : "It's running in Lab mode on a shared computer. Stop it, then start it again here.",
      );
    }
    if (w.status === "running" || w.status === "starting") return w;
    if (w.status === "stopping" || w.status === "burning") {
      throw new ServiceError("conflict", "Workspace is busy, try again in a moment");
    }
    await this.setStatus(id, { status: "starting", lastError: null, labMode: lab });
    let key: Buffer | undefined;
    try {
      key = this.homeKeyFor ? await this.homeKeyFor(userId) : undefined;
      const secrets = this.secretsFor ? await this.secretsFor(userId) : {};
      // Repo workspaces: template + approved system packages, built once and cached by the worker.
      let image: string | undefined;
      if (w.config) {
        const cfg = EnvironmentConfig.parse(w.config);
        try {
          image = (await this.worker.buildImage(w.template, cfg.aptPackages)).image ?? undefined;
        } catch (e) {
          if (!(e instanceof BuildFailed)) throw e;
          await this.setStatus(id, {
            status: "error",
            lastError: "Building the image failed",
            setupStatus: "failed",
            setupLog: (await this.mask(userId, e.log.slice(-200))).join("\n"),
          });
          throw new ServiceError(
            "worker_failed",
            "Building the image failed: open the setup log, or ask Claude to fix it",
          );
        }
      }
      await this.worker.start(id, {
        ownerId: userId,
        template: w.template,
        ...(key ? { homeKey: key.toString("base64") } : {}),
        ...(Object.keys(secrets).length ? { secrets } : {}),
        ...(image ? { image } : {}),
        ...(lab ? { lab: true } : {}),
      });
    } catch (err) {
      if (err instanceof ServiceError) throw err;
      console.error(`[pocketdesk] start ${id} failed:`, (err as Error).message);
      await this.setStatus(id, { status: "error", lastError: "Could not start the workspace" });
      await recordAudit(this.db, { userId, action: "workspace.start_failed", target: id });
      throw new ServiceError("worker_failed", "Could not start the workspace");
    } finally {
      key?.fill(0);
    }
    const now = this.now();
    let row = await this.setStatus(id, { status: "running", startedAt: now, lastUsedAt: now });
    // First start of a repo workspace: clone at the approved commit and run the approved setup.
    if (w.config && w.repoUrl && w.repoSha && w.setupStatus !== "done") {
      const cfg = EnvironmentConfig.parse(w.config);
      try {
        await this.worker.startSetup(id, {
          repoUrl: w.repoUrl,
          sha: w.repoSha,
          dir: parseRepoUrl(w.repoUrl).repo,
          commands: cfg.setupCommands,
        });
        row = await this.setStatus(id, { setupStatus: "running", setupLog: null });
      } catch {
        row = await this.setStatus(id, {
          setupStatus: "failed",
          setupLog: "! setup could not be started",
        });
      }
    }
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
    if (w.status === "running" && this.onStopping) {
      await Promise.race([
        this.onStopping(userId, w),
        new Promise((r) => setTimeout(r, 20_000)),
      ]).catch(() => undefined);
    }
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

  /** Replace any of the user's vault secret values that appear in log lines. */
  /** Replace the user's vault values with ••• (for anything shown to a person or an agent). */
  async maskText(userId: string, text: string): Promise<string> {
    return (await this.mask(userId, [text]))[0] ?? "";
  }

  async mask(userId: string, lines: string[]): Promise<string[]> {
    const secrets: Record<string, string> =
      (await this.secretsFor?.(userId).catch(() => ({}))) ?? {};
    return lines.map((l) => maskSecrets(l, Object.values(secrets)));
  }

  /** Setup progress: live from the worker while running; persisted (masked) once finished. */
  async setup(
    userId: string,
    id: string,
  ): Promise<{ status: WorkspaceRow["setupStatus"]; lines: string[] }> {
    const w = await this.owned(userId, id);
    if (w.setupStatus !== "running")
      return { status: w.setupStatus, lines: w.setupLog ? w.setupLog.split("\n") : [] };
    const live = await this.worker.getSetup(id).catch(() => null);
    if (!live || live.state === "idle") return { status: "running", lines: [] };
    const lines = await this.mask(userId, live.lines.slice(-200));
    if (live.state === "done" || live.state === "failed") {
      await this.setStatus(id, { setupStatus: live.state, setupLog: lines.join("\n") });
      await Promise.resolve(this.onSetupFinished?.(w, live.state)).catch(() => undefined);
      return { status: live.state, lines };
    }
    return { status: "running", lines };
  }

  /** Replace the approved config (e.g. Claude's fix after a failed setup). Setup runs again on next start. */
  async replaceConfig(userId: string, id: string, input: unknown): Promise<WorkspaceRow> {
    const w = await this.owned(userId, id);
    const parsed = z
      .object({ config: EnvironmentConfig, acknowledgeFlags: z.boolean().default(false) })
      .safeParse(input);
    if (!parsed.success || !w.repoUrl) throw new ServiceError("invalid", "Invalid config");
    if (parsed.data.config.template !== w.template)
      throw new ServiceError("invalid", "The template can't change");
    const cfg = parsed.data.config;
    const commands = [...cfg.setupCommands, ...(cfg.startCommand ? [cfg.startCommand] : [])];
    const flagged = checkCommands(commands).filter((c) => c.flags.length > 0);
    if (flagged.length > 0 && !parsed.data.acknowledgeFlags) {
      throw new ServiceError("invalid", `Review the ${flagged.length} flagged command(s) first`);
    }
    return this.setStatus(id, {
      config: cfg,
      configApprovedAt: this.now(),
      setupStatus: null,
      lastError: null,
    });
  }

  /**
   * Repo tour, generated once per workspace (its commit is fixed) and stored wrapped.
   * `generate` is only called when there's no cached tour.
   */
  async tour(
    userId: string,
    id: string,
    crypt: { wrap: (b: Buffer, ctx: string) => string; unwrap: (w: string, ctx: string) => Buffer },
    generate: (repoUrl: string, sha: string) => Promise<{ lines: string[] }>,
  ): Promise<{ lines: string[]; cached: boolean }> {
    const w = await this.owned(userId, id);
    if (!w.repoUrl || !w.repoSha)
      throw new ServiceError("not_found", "This workspace isn't from a repo");
    const ctx = `pocketdesk:tour:${userId}:${id}:${w.repoSha}`;
    if (w.tourWrapped)
      return {
        ...(JSON.parse(crypt.unwrap(w.tourWrapped, ctx).toString()) as { lines: string[] }),
        cached: true,
      };
    const tour = await generate(`${w.repoUrl}/tree/${w.repoSha}`, w.repoSha);
    await this.setStatus(id, {
      tourWrapped: crypt.wrap(Buffer.from(JSON.stringify({ lines: tour.lines })), ctx),
    });
    return { lines: tour.lines, cached: false };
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
