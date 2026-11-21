# Pocketdesk

Your workspace on any computer. Sign in on a lab or café PC, code in VS Code or a Linux desktop
right in the browser, log out, and leave nothing behind. Claude sets up environments from a GitHub
repo and recaps your last session; bring your own AI through MCP.

> Status: **M0–M2 done.** Next: M3 (Claude features). Plan: [docs/BUILD_PLAN.md](docs/BUILD_PLAN.md) · Handoff: [docs/HANDOFF.md](docs/HANDOFF.md)

![Dashboard](docs/screenshots/dashboard.png)

## Quick start (dev)

Requirements: Node 20+, pnpm 10 (`corepack enable`), Docker 24+.

```bash
pnpm install
cp .env.example .env        # dev defaults; never commit real secrets
pnpm dev                    # Postgres, MinIO, Caddy, web, worker
```

Database migrations run automatically (the one-shot `migrate` service) before web starts.
To run them by hand: `DATABASE_URL=postgresql://pocketdesk:pocketdesk@localhost:5432/pocketdesk pnpm --filter @pocketdesk/web db:migrate`.

Open <https://pocketdesk.localhost> (workspaces are served from <https://ws.pocketdesk.localhost>) (accept Caddy's local certificate the first time) and sign in:

- **Email:** enter any address; the magic link is printed in the web container's logs
  (`docker compose -f infra/docker-compose.dev.yml logs -f web`).
- **GitHub:** create an OAuth app (callback `https://pocketdesk.localhost/api/auth/callback/github`)
  and set `GITHUB_ID` / `GITHUB_SECRET` in `.env`.

- Web health: <https://pocketdesk.localhost/api/health>
- MinIO console: <http://127.0.0.1:9001>
- Stop: `pnpm dev:down`

Without Docker (quick UI work): `pnpm --filter @pocketdesk/core build && pnpm dev:local`
→ web on :3000, worker on :4000 (set `WORKER_TOKEN` in your shell).

## Encrypted homes (Linux hosts)

Set `HOME_STORAGE=luks` for the worker (it needs root for `cryptsetup` and `mount`). Each user's
home is a LUKS2 file that's only unlocked while one of their workspaces runs. Keep
`VAULT_MASTER_KEY` safe and backed up: without it, encrypted homes can't be opened.
The dev default `HOME_STORAGE=volume` is **not** encrypted at rest.

## Host hardening (Linux hosts)

```bash
sudo infra/host-hardening.sh check   # or: apply
```

Turns off unencrypted swap and core dumps so RAM-only workspace data and keys never land on disk.

## Workspace firewall (Linux hosts)

Run once per boot (and after Docker restarts) so workspaces can't reach your machine, your LAN or
cloud metadata:

```bash
sudo infra/iptables-workspaces.sh apply     # status | remove
```

Docker Desktop (Windows/macOS) can't use this; that's fine for local development, not for hosting.

## Worker API (internal, needs `Authorization: Bearer $WORKER_TOKEN`)

| Method | Path                       | Body                             | Result                                                  |
| ------ | -------------------------- | -------------------------------- | ------------------------------------------------------- |
| POST   | `/v1/workspaces/:id/start` | `{ ownerId, template, limits? }` | `{ workspaceId, containerId, runtime, upstream }`       |
| POST   | `/v1/workspaces/:id/stop`  | —                                | 204                                                     |
| GET    | `/v1/workspaces/:id`       | —                                | `{ workspaceId, state: running \| stopped \| missing }` |

Build the python-ds image before starting one: `docker build -t pocketdesk/python-ds templates/python-ds`.

## Checks (same as CI)

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

## Layout

```text
apps/web        Next.js PWA: dashboard, auth, API
apps/worker     Docker lifecycle, builds, encrypted volumes, wipe (internal only)
apps/web/mcp    Remote MCP server (/mcp) for bring-your-own-AI, inside the web app
packages/core   Shared zod schemas and safety checks
templates       Workspace templates (Dockerfile + pocketdesk.json)
infra           docker compose, Caddyfile, host scripts
evals           Config, recap, red-team and isolation evals
```

See `CLAUDE.md` for architecture rules and the per-task workflow.
