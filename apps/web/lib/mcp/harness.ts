import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Scope } from "../oauth/oauth";
import { buildMcpServer, type McpContext, type McpDeps } from "./server";

/** Test helper: an MCP client wired to a Pocketdesk MCP server in memory, with given scopes. */
export async function connectInMemory(
  ctx: McpContext,
  deps: McpDeps,
  scopes: Scope[] = ["workspaces:read", "workspaces:act"],
  clientCapabilities: ConstructorParameters<typeof Client>[1] = {},
) {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const send = clientT.send.bind(clientT);
  clientT.send = (message, options) =>
    send(message, { ...options, authInfo: { token: "t", clientId: "c", scopes } });
  const server = buildMcpServer(ctx, deps);
  await server.connect(serverT);
  const client = new Client({ name: "test", version: "1" }, clientCapabilities);
  await client.connect(clientT);
  return { client, server };
}
