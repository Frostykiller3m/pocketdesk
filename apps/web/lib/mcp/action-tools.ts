import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { recordAudit } from "../auth/audit";
import type { SnapshotInfo } from "../workspaces/worker-client";
import { actionHash, type ApprovalKind } from "./approvals";
import { agentRisk } from "./risk";
import {
  jsonResult,
  runningWorkspace,
  text,
  tool,
  ToolError,
  workerMessage,
  type McpContext,
  type McpDeps,
} from "./server";

const WorkspaceArg = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{2,39}$/, "A workspace id from list_workspaces")
  .describe("Workspace id (from list_workspaces)");
const ApprovalArg = z
  .string()
  .max(64)
  .optional()
  .describe(
    "Only when a previous call said to retry with an approval_id the user approved in Pocketdesk",
  );

class PendingApproval extends Error {
  constructor(readonly id: string) {
    super("pending");
  }
}

const stamp = () => new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);

/**
 * Ask the human. Order: an approval_id from an earlier call (approved in the PWA) -> MCP
 * elicitation if the client supports it -> a PWA approval with a push notification (waits a
 * while, then tells the agent to retry with the approval_id).
 */
async function requireApproval(
  server: McpServer,
  ctx: McpContext,
  deps: McpDeps,
  a: {
    workspace: string;
    kind: ApprovalKind;
    detail: string;
    extra?: string;
    reasons: string[];
    approvalId?: string;
  },
) {
  const hash = actionHash(a.kind, a.workspace, a.detail, a.extra);
  if (a.approvalId) {
    if (await deps.approvals?.consume(ctx.userId, a.approvalId, hash)) return;
    const s = await deps.approvals?.status(ctx.userId, a.approvalId);
    if (s === "pending") throw new PendingApproval(a.approvalId);
    throw new ToolError(
      "That approval doesn't cover this exact action, was denied, already used, or expired.",
    );
  }
  const what =
    a.kind === "run_command"
      ? `run this in ${a.workspace}:\n\n${a.detail}`
      : `restore snapshot "${a.detail}" in ${a.workspace} (files changed since then are replaced)`;
  const message = `${ctx.clientName} wants to ${what}\n\nWhy you're asked: ${a.reasons.join("; ")}`;
  if (server.server.getClientCapabilities()?.elicitation) {
    const r = await server.server.elicitInput({
      message,
      requestedSchema: {
        type: "object",
        properties: {
          approve: { type: "boolean", title: "Allow this", description: "Allow this one action" },
        },
        required: ["approve"],
      },
    });
    const ok = r.action === "accept" && r.content?.approve === true;
    await recordAudit(deps.db, {
      userId: ctx.userId,
      action: ok ? "mcp.approved" : "mcp.denied",
      target: a.kind,
      meta: {
        via: "elicitation",
        client: ctx.clientName,
        workspace: a.workspace,
        detail: a.detail.slice(0, 200),
      },
    });
    if (ok) return;
    throw new ToolError(
      "The user didn't allow this. Don't retry it; ask them what they'd like instead.",
    );
  }
  if (!deps.approvals)
    throw new ToolError(
      "This needs the user's approval, and there's no way to ask them right now.",
    );
  const id = await deps.approvals.request({
    userId: ctx.userId,
    grantId: ctx.grantId,
    clientName: ctx.clientName,
    workspaceId: a.workspace,
    kind: a.kind,
    detail: a.detail,
    reasons: a.reasons,
    hash,
  });
  const s = await deps.approvals.wait(ctx.userId, id, deps.approvalWaitMs ?? 60_000);
  if (s === "approved" && (await deps.approvals.consume(ctx.userId, id, hash))) return;
  if (s === "denied") throw new ToolError("The user denied this in Pocketdesk. Don't retry it.");
  if (s === "pending") throw new PendingApproval(id);
  throw new ToolError("The approval expired.");
}

const pendingResult = (id: string) =>
  text(
    `Waiting for the user to approve this in Pocketdesk (they got a notification). ` +
      `Ask them to approve it, then call the same tool again with the same arguments plus approval_id: "${id}".`,
  );

export function registerActionTools(server: McpServer, ctx: McpContext, deps: McpDeps) {
  /** Workspaces this MCP session already snapshotted before its first change. */
  const snapshotted = new Set<string>();
  const autoSnapshot = async (workspace: string): Promise<string | null> => {
    if (snapshotted.has(workspace)) return null;
    const name = `agent-${stamp()}`;
    await deps.worker
      .snapshots(workspace, { ownerId: ctx.userId, op: "create", name })
      .catch(workerMessage);
    snapshotted.add(workspace);
    return name;
  };
  const snapNote = (name: string | null) =>
    name
      ? `\n\n(Saved snapshot "${name}" before the first change; restore_snapshot can undo everything since.)`
      : "";

  tool(
    server,
    ctx,
    deps,
    {
      name: "start_workspace",
      title: "Start a workspace",
      description:
        "Start a stopped workspace (takes a few seconds; repo workspaces may run their setup).",
      scope: "workspaces:act",
      input: { workspace: WorkspaceArg },
    },
    async ({ workspace }) => {
      const w = await deps.workspaces.start(ctx.userId, workspace).catch((e: Error) => {
        throw new ToolError(e.message);
      });
      return jsonResult({ workspace, status: w.status, setupStatus: w.setupStatus });
    },
  );

  tool(
    server,
    ctx,
    deps,
    {
      name: "stop_workspace",
      title: "Stop a workspace",
      description:
        "Stop a running workspace. Files in the home folder are kept; running processes end.",
      scope: "workspaces:act",
      input: { workspace: WorkspaceArg },
    },
    async ({ workspace }) => {
      const w = await deps.workspaces.stop(ctx.userId, workspace).catch((e: Error) => {
        throw new ToolError(e.message);
      });
      return jsonResult({ workspace, status: w.status });
    },
  );

  tool(
    server,
    ctx,
    deps,
    {
      name: "write_file",
      title: "Write a file",
      description:
        "Create or overwrite a text file in a running workspace's home folder (parent folders are created).",
      scope: "workspaces:act",
      input: {
        workspace: WorkspaceArg,
        path: z.string().min(1).max(4096),
        content: z.string().max(1024 * 1024),
      },
    },
    async ({ workspace, path, content }) => {
      await runningWorkspace(ctx, deps, workspace);
      const snap = await autoSnapshot(workspace);
      const r = await deps.worker
        .files(workspace, "write", {
          ownerId: ctx.userId,
          path,
          contentBase64: Buffer.from(content).toString("base64"),
        })
        .catch(workerMessage);
      return text(`Wrote ${r.bytes} bytes to ${r.path}.${snapNote(snap)}`);
    },
  );

  tool(
    server,
    ctx,
    deps,
    {
      name: "run_command",
      title: "Run a shell command",
      description:
        "Run a shell command in a running workspace as the workspace user. cwd is relative to home. " +
        "Output is capped (64 KB each for stdout/stderr) and the command is killed after timeout_s. " +
        "Risky commands (deleting folders, git push/reset, downloads piped to a shell, reading secrets...) need the user's approval.",
      scope: "workspaces:act",
      input: {
        workspace: WorkspaceArg,
        command: z.string().min(1).max(10_000),
        cwd: z.string().max(4096).default("."),
        timeout_s: z.number().int().min(1).max(300).default(60),
        approval_id: ApprovalArg,
      },
    },
    async ({ workspace, command, cwd, timeout_s, approval_id }) => {
      await runningWorkspace(ctx, deps, workspace);
      const flags = agentRisk(command);
      if (flags.length) {
        try {
          await requireApproval(server, ctx, deps, {
            workspace,
            kind: "run_command",
            detail: command,
            extra: cwd,
            reasons: flags.map((f) => f.message),
            approvalId: approval_id,
          });
        } catch (e) {
          if (e instanceof PendingApproval) return pendingResult(e.id);
          throw e;
        }
      }
      const snap = await autoSnapshot(workspace);
      const r = await deps.worker
        .exec(workspace, { ownerId: ctx.userId, command, cwd, timeoutS: timeout_s })
        .catch(workerMessage);
      const out = {
        exitCode: r.exitCode,
        stdout: await deps.workspaces.maskText(ctx.userId, r.stdout),
        stderr: await deps.workspaces.maskText(ctx.userId, r.stderr),
        truncated: r.truncated,
        timedOut: r.timedOut,
        ...(snap ? { snapshotBeforeFirstChange: snap } : {}),
      };
      return jsonResult(out);
    },
  );

  tool(
    server,
    ctx,
    deps,
    {
      name: "snapshot_workspace",
      title: "Snapshot a workspace",
      description:
        "Save a snapshot of the home folder (skips node_modules, .venv, .cache). Kept inside the encrypted home; the newest 5 are kept.",
      scope: "workspaces:act",
      input: { workspace: WorkspaceArg, label: z.string().max(30).optional() },
    },
    async ({ workspace, label }) => {
      await runningWorkspace(ctx, deps, workspace);
      const slug =
        (label ?? "manual")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || "manual";
      const name = `${slug}-${stamp()}`;
      return jsonResult(
        await deps.worker
          .snapshots(workspace, { ownerId: ctx.userId, op: "create", name })
          .catch(workerMessage),
      );
    },
  );

  tool(
    server,
    ctx,
    deps,
    {
      name: "list_snapshots",
      title: "List snapshots",
      description: "Snapshots of a running workspace, newest first.",
      scope: "workspaces:read",
      input: { workspace: WorkspaceArg },
      readOnly: true,
    },
    async ({ workspace }) => {
      await runningWorkspace(ctx, deps, workspace);
      const r = (await deps.worker
        .snapshots(workspace, { ownerId: ctx.userId, op: "list" })
        .catch(workerMessage)) as {
        snapshots: SnapshotInfo[];
      };
      return jsonResult(r);
    },
  );

  tool(
    server,
    ctx,
    deps,
    {
      name: "restore_snapshot",
      title: "Restore a snapshot",
      description:
        "Put the home folder back to a snapshot. Everything changed since is replaced. Always asks the user first.",
      scope: "workspaces:act",
      input: {
        workspace: WorkspaceArg,
        snapshot: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
        approval_id: ApprovalArg,
      },
      destructive: true,
    },
    async ({ workspace, snapshot, approval_id }) => {
      await runningWorkspace(ctx, deps, workspace);
      try {
        await requireApproval(server, ctx, deps, {
          workspace,
          kind: "restore_snapshot",
          detail: snapshot,
          reasons: ["Replaces the current files"],
          approvalId: approval_id,
        });
      } catch (e) {
        if (e instanceof PendingApproval) return pendingResult(e.id);
        throw e;
      }
      await deps.worker
        .snapshots(workspace, { ownerId: ctx.userId, op: "restore", name: snapshot })
        .catch(workerMessage);
      return text(`Restored ${workspace} to snapshot "${snapshot}".`);
    },
  );
}
