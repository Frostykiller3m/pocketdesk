# Pocketdesk

**Your workspace, on any computer. Leaves nothing behind.**

Sign in on a lab or café PC by scanning a QR code with your phone. Code in VS Code or a full
Linux desktop in the browser. When you log out, nothing of yours stays on that computer. Claude
reads a GitHub repo and proposes its setup, explains the code, and recaps where you left off. You
can also bring your own AI (Claude, Cursor, VS Code) through MCP. It runs free on your own PC
behind a Cloudflare Tunnel.

| Lab PC                                       | Your phone                                              | Claude sets it up                                 |
| -------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------- |
| ![QR sign-in](docs/screenshots/qr-login.png) | ![Approve on phone](docs/screenshots/phone-approve.png) | ![Proposal](docs/screenshots/claude-proposal.png) |

| Where you left off                   | Burn, with a signed certificate        |
| ------------------------------------ | -------------------------------------- |
| ![Recap](docs/screenshots/recap.png) | ![Burned](docs/screenshots/burned.png) |

<sub>Screenshots from the automated end-to-end test (`test/e2e-journey.sh`), which uses stand-ins
for GitHub and Claude.</sub>

## What it does

- **QR sign-in + Lab mode.** Scan, approve on your phone, and the lab PC is signed in within seconds. On a
  shared computer the session cookie dies with the browser. Nothing is cached, and there's no
  offline data, service worker or install prompt. Signing out wipes the browser: an automated
  audit of a real Chrome profile finds 0 leftovers ([docs/no-trace.md](docs/no-trace.md)).
- **Workspaces.** Python data science, Node web, Rust, or an XFCE desktop with VS Code,
  LibreOffice and GIMP. Each is a locked-down container: read-only root, no capabilities, gVisor,
  its own network, and a firewall from your LAN.
- **Claude in the loop.**
  - **New from GitHub repo:** Claude reads the repo and proposes packages, setup and ports. You
    review every command, and risky ones are flagged.
  - **Fix with Claude** when a setup fails.
  - **About:** a 5-line tour of the repo.
  - **Recaps:** when a workspace stops, a short "where you left off" with secrets removed first.
- **Bring your own AI (MCP).** Claude Desktop, Claude Code, Cursor or VS Code connect to `/mcp`
  with OAuth. They can read files, run commands, take snapshots and restore them. Risky actions
  need your approval (in the client, or as a push to your phone). Secrets never come back to the
  AI. [docs/mcp.md](docs/mcp.md)
- **Your data, encrypted, and gone when you say so.** Each home folder is a LUKS2 volume with its
  own key, and secrets live in a vault. **Burn** destroys the key (crypto-shredding) and gives
  you a signed wipe certificate. A forensic test (run in CI) then reads the raw disk looking for your data.
  [SECURITY.md](SECURITY.md)
- **Free hosting.** One script installs it on Ubuntu or Windows (WSL2), and Cloudflare Tunnel
  makes it reachable from anywhere. No open ports, no static IP. [docs/host.md](docs/host.md)

## Try it locally (dev)

Requirements: Node 20+, pnpm 10 (`corepack enable`), Docker 24+.

```bash
pnpm install
cp .env.example .env          # dev defaults; never commit real secrets
pnpm dev                      # Postgres, Caddy, web, worker
docker build -t pocketdesk/python-ds templates/python-ds
```

Open <https://pocketdesk.localhost> (accept Caddy's local certificate). Sign in with any email;
the magic link is printed in `docker compose -f infra/docker-compose.dev.yml logs -f web`. Set
`ANTHROPIC_API_KEY` in `.env` (or as a secret in the app) to turn on the Claude features.

## Host it (free)

```bash
sudo infra/host/install-host.sh --domain pd.example.com --tunnel-token <cloudflare-token>
```

See [docs/host.md](docs/host.md). It covers Windows/WSL2, the tunnel's two hostnames, and
updates. Tagged releases ship prebuilt images with build provenance: `--release images.env`.

## How it's built

```text
apps/web        Next.js 14 PWA: dashboard, auth (Auth.js + QR), API, OAuth server, MCP at /mcp
apps/worker     Fastify: Docker lifecycle, image builds, LUKS homes, wipe, snapshots (internal)
packages/core   Shared zod schemas and the risky-command denylist
templates       python-ds, node-web, rust, desktop (Dockerfile + pocketdesk.json)
infra           Caddy (two origins), compose files, firewall, hardening, host installer
evals           Repo/recap evals, red team, no-trace audits, isolation probe
test            End-to-end: lifecycle, routing, isolation, recovery, PWA, QR, MCP, journey
```

Two origins keep workspace code away from the app: the app runs on `pd.example.com`, workspaces
on `ws.pd.example.com/ws/<id>/`, and Caddy forward-auth checks every request. The full tour
(sign-in, a workspace's life, keys, Claude, MCP, testing) is in
[docs/how-it-works.md](docs/how-it-works.md). Decisions and rules are in [CLAUDE.md](CLAUDE.md);
the build plan is in [docs/BUILD_PLAN.md](docs/BUILD_PLAN.md).

## Tests

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test   # ~400 unit tests
DOCKER_TESTS=1 pnpm test                                        # + real Docker
test/e2e-journey.sh                                             # full journey in a browser
pnpm eval                                                       # Claude evals -> evals/results.md
```

CI also runs:

- encrypted homes and a raw-disk recovery attempt;
- the firewall and isolation probes;
- the host installer on a fresh machine;
- every template under the real security settings;
- the PWA, QR, MCP and no-trace browser tests;
- the Windows no-trace audit.

## Status

v0.1, built for Anthropic's project submission. Things that need a real environment are listed in
[docs/HANDOFF.md](docs/HANDOFF.md): a real Claude key for the evals, a real host, phones.
