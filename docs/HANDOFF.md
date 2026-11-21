# Handoff: continuing Pocketdesk in Claude Code

Built so far (M0–M2) in a Claude cowork session; continue with Claude Code using `/task <id>`.

## Status

| Milestone                                    | State                           |
| -------------------------------------------- | ------------------------------- |
| M0 Foundations                               | done                            |
| M1 First workspace end to end                | done                            |
| M2 Encrypted storage, wipe, backups, secrets | done (see "verify first")       |
| M3–M8                                        | to do, see `docs/BUILD_PLAN.md` |

Tests at handoff: 122 unit, 41 real-Docker, e2e routing 13/13, lifecycle 38/38, isolation 13/13,
recovery 5/5 (partial: no device-mapper in the build sandbox).

## Verify first (things the build sandbox couldn't run)

1. **Push to GitHub and check CI.** Especially the `luks` and `recovery` jobs: they're the
   only place the full encrypted-home flow (unlock, mount, write, lock, scan raw disk, backups)
   has run end to end. If they fail, fix that before M3.
2. **Build the real template image** (Docker Hub was blocked in the sandbox):
   `docker build -t pocketdesk/python-ds templates/python-ds`, then start a workspace from the
   dashboard and open it. Check code-server works with the read-only root filesystem.
3. **Look at the dashboard** with `pnpm dev` (only partly checked by screenshot).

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
/task M3-T1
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
