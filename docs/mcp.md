# Bring your own AI (MCP)

Pocketdesk is a remote MCP server. Any MCP client that supports **Streamable HTTP + OAuth** can
work in your workspaces: Claude (desktop, web, Claude Code), Cursor, VS Code and others.

```
https://<your-pocketdesk-host>/mcp
```

The first time you connect, the client opens a Pocketdesk page in your browser. You sign in,
see what the app is asking for, and press **Allow**. No API keys to copy.

> Use the public URL people sign in at (your Cloudflare Tunnel hostname, for example). For local
> dev, `https://pocketdesk.localhost/mcp` only works if the client trusts Caddy's local CA. A
> tunnel URL is simpler.

## Connect a client

### Claude Code

```bash
claude mcp add --transport http pocketdesk https://<host>/mcp
```

Then run `/mcp` inside Claude Code and pick **pocketdesk → Authenticate**.

### Claude desktop and claude.ai

Go to **Settings → Connectors → Add custom connector**, give it the name `Pocketdesk` and the URL
`https://<host>/mcp`, then press **Connect**.

### Cursor

In `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "pocketdesk": { "url": "https://<host>/mcp" }
  }
}
```

### VS Code (Copilot agent mode)

In `.vscode/mcp.json`:

```json
{
  "servers": {
    "pocketdesk": { "type": "http", "url": "https://<host>/mcp" }
  }
}
```

### MCP Inspector (testing)

```bash
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP, URL: https://<host>/mcp, then "Open Auth Settings" -> Quick OAuth Flow
```

## What the AI can do

| Tool                 | Permission        | What it does                                                    |
| -------------------- | ----------------- | --------------------------------------------------------------- |
| `list_workspaces`    | `workspaces:read` | Your workspaces and whether they're running                     |
| `read_file`          | `workspaces:read` | Read a text file in the home folder (256 KB)                    |
| `list_dir`           | `workspaces:read` | List a folder                                                   |
| `search_files`       | `workspaces:read` | Plain-text search, like `grep -rn`                              |
| `get_preview_url`    | `workspaces:read` | The link that opens the workspace in your browser               |
| `list_snapshots`     | `workspaces:read` | Snapshots of a workspace                                        |
| `start_workspace`    | `workspaces:act`  | Start a workspace                                               |
| `stop_workspace`     | `workspaces:act`  | Stop a workspace (files are kept)                               |
| `write_file`         | `workspaces:act`  | Create or overwrite a file                                      |
| `run_command`        | `workspaces:act`  | Run a shell command (60 s by default, 300 s max, output capped) |
| `snapshot_workspace` | `workspaces:act`  | Save a snapshot of the home folder                              |
| `restore_snapshot`   | `workspaces:act`  | Roll the home folder back (always asks you first)               |

Resources: `pocketdesk://workspaces/<id>/recap` (your last session recap) and
`pocketdesk://workspaces/<id>/setup-log`.

Prompts: **resume-session** ("pick up where I left off") and **explain-repo** (a short tour of
the code).

## Safety

- **Your account, your permissions.** The app sees only your workspaces. A client that asked for
  read-only access can't call action tools.
- **Home folder only.** File paths are resolved inside the container (symlinks followed) and must
  stay inside `/home/pocketdesk`. Commands run as the unprivileged workspace user, in the same
  locked-down container you use.
- **Secrets stay hidden.** Your vault values are replaced with `•••` in everything an AI app gets
  back: file contents, search hits and command output.
- **Risky actions ask you first.** Deleting folders, `git push` or `git reset --hard`, downloads
  piped into a shell, reading the secrets file, and every snapshot restore all need your approval.
  If the client supports MCP elicitation, the question appears in the client. If not, your
  phone gets a push notification and the request shows on the dashboard. An approval covers
  that one exact command, once, for 10 minutes.
- **Undo.** Before an app's first change in a session, Pocketdesk snapshots the workspace.
  Snapshots live inside your encrypted home and are destroyed by Burn.
- **Limits and logs.** Each connection gets 120 calls a minute, 30 of them actions. Every call
  goes into your audit log.
- **Revoke any time.** Use **Dashboard → Connected AI apps → Disconnect**, or **Kill all agent
  access**. Burning everything also disconnects every app. Lab-mode (shared computer) sessions
  can't connect apps or approve actions.

## How the auth works (for client authors)

- `GET /.well-known/oauth-protected-resource/mcp` (RFC 9728) points to the authorization server
  (`/.well-known/oauth-authorization-server`, RFC 8414).
- Dynamic client registration at `/oauth/register` (RFC 7591). Clients are public: no client
  secret. Redirect URIs must be `https://`, `http://localhost` / `127.0.0.1` (any port), or a
  private-use scheme such as `cursor://`.
- Authorization code with PKCE (`S256` only) at `/oauth/authorize`. The `resource` parameter
  (RFC 8707) must be the `/mcp` URL if it is sent. Redirects back include `iss` (RFC 9207).
- `/oauth/token` issues an opaque access token (1 hour) and a refresh token (30 days). Refresh
  tokens rotate; reusing an old one revokes the whole connection.
- `/oauth/revoke` (RFC 7009).
- `/mcp` takes only `Authorization: Bearer`, never cookies. A 401 carries
  `WWW-Authenticate: Bearer resource_metadata="…"`.
