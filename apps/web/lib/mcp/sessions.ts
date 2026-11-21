import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

/**
 * Live MCP sessions (one web process on one host, so memory is fine). A session belongs to the
 * user whose token initialized it; requests with another user's token are refused.
 */
interface Entry {
  transport: WebStandardStreamableHTTPServerTransport;
  server: McpServer;
  userId: string;
  grantId: string;
  lastSeen: number;
}

const IDLE_MS = 30 * 60_000;
const MAX = 500;
const sessions = new Map<string, Entry>();

export function getSession(id: string): Entry | undefined {
  const e = sessions.get(id);
  if (e) e.lastSeen = Date.now();
  return e;
}

export async function newSession(
  owner: { userId: string; grantId: string },
  build: () => McpServer,
): Promise<Entry> {
  sweep();
  const server = build();
  const entry: Entry = {
    server,
    userId: owner.userId,
    grantId: owner.grantId,
    lastSeen: Date.now(),
    transport: new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, entry);
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
      },
    }),
  };
  entry.transport.onclose = () => {
    if (entry.transport.sessionId) sessions.delete(entry.transport.sessionId);
  };
  await server.connect(entry.transport);
  return entry;
}

/** Drop every session of a revoked connection (or all of a user's). */
export function closeSessions(match: { grantId?: string; userId?: string }) {
  for (const [id, e] of sessions) {
    if (
      (match.grantId && e.grantId === match.grantId) ||
      (match.userId && e.userId === match.userId)
    ) {
      sessions.delete(id);
      void e.server.close().catch(() => undefined);
    }
  }
}

function sweep() {
  const now = Date.now();
  for (const [id, e] of sessions) {
    if (now - e.lastSeen > IDLE_MS || sessions.size > MAX) {
      sessions.delete(id);
      void e.server.close().catch(() => undefined);
    }
  }
}

export const sessionCount = () => sessions.size;
