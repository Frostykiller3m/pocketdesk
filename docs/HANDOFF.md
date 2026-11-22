# Handoff: continuing Pocketdesk in Claude Code

Built so far (M0–M8 tooling) in a Claude cowork session; continue with Claude Code using `/task <id>`.

## Status

| Milestone                                    | State                                                   |
| -------------------------------------------- | ------------------------------------------------------- |
| M0 Foundations                               | done                                                    |
| M1 First workspace end to end                | done                                                    |
| M2 Encrypted storage, wipe, backups, secrets | done (see "verify first")                               |
| M3 Claude: repo setup, fixes, recaps, tour   | done (AI calls mocked: no API key here)                 |
| M4 PWA, push, QR login, Lab mode             | done                                                    |
| M5 Bring your own AI (MCP + OAuth)           | done                                                    |
| M6 Host installer, tunnel, templates         | done (T5 Rust worker deferred)                          |
| M7 Hardening, E2E, evals                     | done (evals need a real key to score)                   |
| M8 Release, docs, demo, submit               | T1–T2 done; T3 tooling done, video to record; T4 submit |

Tests at handoff: 278 unit, 16 real-Docker, e2e lifecycle 38/38, routing 13/13, isolation 13/13,
browser suites: PWA, QR sign-in + Lab mode, MCP/OAuth (incl. the official MCP Inspector).

## Verify first (things the build sandbox couldn't run)

1. ~~Push to GitHub and check CI.~~ Done 2026-11-22: every job green, including luks,
   recovery, host-install (with gVisor through the pinned key) and all four templates, on
   ubuntu-latest (26.04) and 24.04. Template downloads are pinned by sha256. The `release.yml`
   action bumps are only exercised by the first tag.
2. **Real Claude calls.** Add `ANTHROPIC_API_KEY` (and `ANTHROPIC_MODEL` if you want another
   model) and try: New workspace from a GitHub repo, "Fix with Claude", a recap, "About".
3. **On a real host:** `sudo infra/host/install-host.sh --domain <yours> --tunnel-token <t>`
   (see `docs/host.md`). gVisor's key fingerprint is already pinned in `infra/host/pins.env`.
4. **Phone + lab PC:** install the PWA, QR sign-in, Lab mode sign-out, push notifications.
5. **MCP:** `claude mcp add --transport http pocketdesk https://<host>/mcp` (see `docs/mcp.md`).

## Running on Windows

- Recommended: use **WSL2 (Ubuntu)** with Docker Desktop's WSL2 backend, and keep the repo inside
  the WSL filesystem (`~/projects/pocketdesk` in Ubuntu) for speed. From Windows, clone it there:
  `git clone /mnt/c/Users/PC/projects/pocketdesk ~/projects/pocketdesk`.
- In WSL2 you can also run the Linux-only parts: `infra/iptables-workspaces.sh`,
  `infra/host-hardening.sh`, `HOME_STORAGE=luks`, and the e2e scripts (they need `sudo`, `caddy`,
  `cryptsetup`, `restic`; on Ubuntu: `sudo apt install cryptsetup-bin restic` + Caddy from
  caddyserver.com).
- Plain Windows + Docker Desktop works for `pnpm dev` with `HOME_STORAGE=volume` (not encrypted
  at rest, no firewall). Fine for UI work.
- `.gitattributes` forces LF line endings so the shell scripts keep working.

## Quick start

```bash
corepack enable && pnpm install
cp .env.example .env          # dev-only values; generate real secrets for anything shared
pnpm dev                      # https://pocketdesk.localhost (workspaces: https://ws.pocketdesk.localhost)
```

Sign in with any email; the magic link is in `docker compose -f infra/docker-compose.dev.yml logs web`.

## How to continue

```text
/task M8-T1
```

Claude Code reads CLAUDE.md + the task, plans, builds, proves it with tests, and merges. One task
per session keeps context small. Tick tasks off in `docs/BUILD_PLAN.md` as you go.

## Things learned the hard way (also in CLAUDE.md)

- Raw-disk scans must use O_DIRECT, or stale page cache hides data (false "nothing found").
- Caddy directive order: use `route {}` when auth must see the original path.
- Docker stores container env in plain text on disk: secrets go via exec stdin into tmpfs.
- restic can't open `/dev/stdin` when stdin is a socket: use `--password-command cat`.
- One zod major version across packages.
- Caddy's Go resolver re-reads `/etc/hosts` every 5 s (only matters in host-based tests).
