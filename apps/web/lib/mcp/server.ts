import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { z, ZodRawShape } from "zod";
import { recordAudit } from "../auth/audit";
import type { Db } from "../db/client";
import type { Scope } from "../oauth/oauth";
import { toView, type WorkspaceService } from "../workspaces/service";

/** Who is calling: fixed for the MCP session (from the token that initialized it). */
export interface McpContext {
  userId: string;
  grantId: string;
  clientName: string;
}

export interface McpDeps {
  db: Db;
  workspaces: WorkspaceService;
}

export type ToolExtra = { authInfo?: { scopes: string[] } };

export class ToolError extends Error {}

export const text = (t: string): CallToolResult => ({ content: [{ type: "text", text: t }] });
export const jsonResult = (v: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(v, null, 2) }],
  structuredContent: v as Record<string, unknown>,
});

/**
 * Register a tool with: a scope check against the *current* token, an audit entry for every
 * call (name, args summary, outcome), and errors returned as tool errors (never stack traces).
 */
export function tool<S extends ZodRawShape>(
  server: McpServer,
  ctx: McpContext,
  deps: McpDeps,
  def: {
    name: string;
    title: string;
    description: string;
    scope: Scope;
    input: S;
    readOnly?: boolean;
    destructive?: boolean;
  },
  run: (
    args: z.objectOutputType<S, z.ZodTypeAny>,
    extra: ToolExtra & Record<string, unknown>,
  ) => Promise<CallToolResult>,
) {
  server.registerTool(
    def.name,
    {
      title: def.title,
      description: def.description,
      inputSchema: def.input,
      annotations: {
        readOnlyHint: def.readOnly ?? false,
        destructiveHint: def.destructive ?? false,
        openWorldHint: false,
      },
    },
    (async (
      args: z.objectOutputType<S, z.ZodTypeAny>,
      extra: ToolExtra & Record<string, unknown>,
    ) => {
      const scopes = extra.authInfo?.scopes ?? [];
      const started = Date.now();
      let outcome = "ok";
      try {
        if (!scopes.includes(def.scope)) {
          outcome = "forbidden";
          return {
            isError: true,
            content: [
              { type: "text", text: `This connection doesn't have the ${def.scope} permission.` },
            ],
          };
        }
        const res = await run(args, extra);
        if (res.isError) outcome = "error";
        return res;
      } catch (err) {
        outcome = "error";
        const msg =
          err instanceof ToolError || (err as { code?: string }).code
            ? (err as Error).message
            : "Something went wrong";
        if (!(err instanceof ToolError)) console.error(`[pocketdesk] mcp ${def.name} failed:`, err);
        return { isError: true, content: [{ type: "text", text: msg }] };
      } finally {
        await recordAudit(deps.db, {
          userId: ctx.userId,
          action: "mcp.call",
          target: def.name,
          meta: {
            client: ctx.clientName,
            grant: ctx.grantId,
            outcome,
            ms: Date.now() - started,
            args: summarize(args),
          },
        }).catch(() => undefined);
      }
    }) as never,
  );
}

/** Audit-friendly args: paths and ids kept, long strings (file contents, commands) trimmed. */
export function summarize(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== "object") return {};
  return Object.fromEntries(
    Object.entries(args).map(([k, v]) => [
      k,
      typeof v === "string" && v.length > 120 ? `${v.slice(0, 120)}… (${v.length} chars)` : v,
    ]),
  );
}

export function buildMcpServer(ctx: McpContext, deps: McpDeps): McpServer {
  const server = new McpServer(
    { name: "pocketdesk", title: "Pocketdesk", version: "0.1.0" },
    {
      capabilities: { tools: {}, resources: {}, prompts: {} },
      instructions:
        "Pocketdesk gives you the user's cloud workspaces (containers with a home folder). Use list_workspaces first. " +
        "Paths are relative to the workspace home. Risky commands ask the user for approval.",
    },
  );

  tool(
    server,
    ctx,
    deps,
    {
      name: "list_workspaces",
      title: "List workspaces",
      description:
        "The user's workspaces with id, name, template, status (running/stopped/...) and last use.",
      scope: "workspaces:read",
      input: {},
      readOnly: true,
    },
    async () => {
      const list = (await deps.workspaces.list(ctx.userId)).map(toView);
      return jsonResult({
        workspaces: list.map((w) => ({
          id: w.id,
          name: w.name,
          template: w.template,
          status: w.status,
          lastUsedAt: w.lastUsedAt,
          repoUrl: w.repoUrl,
          labMode: w.labMode,
        })),
      });
    },
  );

  return server;
}
