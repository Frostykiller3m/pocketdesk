# Pocketdesk — notes for Claude

Pocketdesk is a browser-based temporary workspace. Users sign in from any computer (often a shared
lab PC), work in VS Code (code-server) or a Linux desktop (KasmVNC) running in an isolated container,
log out, and leave nothing behind. Claude proposes environment configs from a GitHub repo and writes
session recaps. Users can bring their own AI through a remote MCP server.

**Plan:** `docs/BUILD_PLAN.md` (remaining tasks M3–M8 with "Done when" checks and prompts).
**Handoff notes:** `docs/HANDOFF.md` (status, what to verify first, Windows/WSL2 setup).
**Run a task:** `/task M3-T1` (see `.claude/commands/task.md`). Former codename: Nomad.

## Architecture

| Part      | Path               | What it does                                                                                       |
| --------- | ------------------ | -------------------------------------------------------------------------------------------------- |
| Web       | `apps/web`         | Next.js 14 App Router PWA: dashboard, auth, API, forward-auth endpoint                             |
| Worker    | `apps/worker`      | Fastify service: Docker lifecycle, builds, encrypted volumes, wipe, recap collector. Internal only |
| MCP       | `apps/web` `/mcp`  | Remote MCP server (Streamable HTTP, OAuth 2.1) inside web: shares auth, DB and services (M5)       |
| Core      | `packages/core`    | Shared zod schemas, denylist checker, secret filter                                                |
| Templates | `templates/<name>` | `Dockerfile` + `pocketdesk.json` manifest per workspace template                                   |
| Infra     | `infra`            | docker compose, Caddyfile, host scripts                                                            |
| Evals     | `evals`            | Config, recap, red-team and isolation evals                                                        |

Request path: browser → Caddy (TLS + forward auth) → web, or → workspace container under
`/ws/<id>/`. The worker is never reachable from the internet.

**Two origins, path-based workspaces.** The app lives on `PUBLIC_HOST`; workspaces live on
`WORKSPACE_HOST` under `/ws/<id>/`. Separate origins mean code running in a workspace can never
read the app's cookies or call its API as the user. One extra hostname, no wildcard, so it still
runs free on tunnel URLs.

**Opening a workspace** (`apps/web/lib/ws`):

1. App origin `GET /api/workspaces/:id/open` checks session + ownership + running, signs a token
   (HMAC, key derived from `AUTH_SECRET`) and 303s to the workspace origin's `/pd-claim?t=…`.
2. `/pd-claim` (≤ 60 s old token) sets HttpOnly cookie `pdws` with `Path=/ws/<id>/`, 303s in.
3. Every `/ws/<id>/*` request: Caddy `forward_auth` → `/api/ws-auth` verifies the token matches
   the path, then checks (15 s cache) that the user still has a live session and owns the running
   workspace. 200 returns `X-Pocketdesk-Upstream: pd-ws-<id>:<port>`; Caddy strips `/ws/<id>`
   and proxies there. Clients can't inject that header (Caddy deletes it first).
4. Logout revokes all sessions, so workspace access ends within 15 s.
   The worker joins the Caddy container (`EDGE_CONTAINER`) to each workspace network.

**Lifecycle** (`apps/web/lib/workspaces`): `WorkspaceService` owns create/start/stop/delete with
ownership checks and audit entries; statuses `stopped → starting → running → stopping → stopped`
(or `error` with a user-safe `lastError`). The web app is the source of truth; `reconcile` fixes
records whose container vanished. API routes use `apiHandler` (session + same-origin CSRF guard +
error mapping). **Idle/max-runtime stops run in web, not the worker**: `/api/ws-auth` sees every
proxied request, so it feeds `ActivityTracker` (≤ 1 write/min/workspace) and a reaper
(`instrumentation-node.ts`, every 60 s) stops workspaces idle for `IDLE_MINUTES` (30) or running
longer than `MAX_RUNTIME_HOURS` (8).

## Decisions

- **Drizzle ORM instead of Prisma**: no engine binaries to download, and tests run on PGlite
  (in-memory Postgres) with the real migrations. Schema: `apps/web/lib/db/schema.ts`;
  migrations: `apps/web/drizzle/` (`pnpm --filter @pocketdesk/web db:generate`).
- **Database sessions, not JWTs**: logout must be enforceable server-side. Sign out = sign out
  everywhere (`revokeAllSessions`), and every auth event lands in `audit_log`.
- **Email magic links are free in dev**: the link prints to the server console. Disabled in
  production unless `EMAIL_DEV_LOG=1` (single-user host) until an SMTP sender is added.

- **One zod version (v3) across the monorepo**: schemas from `@pocketdesk/core` are composed in
  other packages, and mixing zod 3 and 4 breaks at runtime.
- **Workspace containers** are built by `buildContainerSpec` (`apps/worker/src/workspaces/spec.ts`).
  Its security invariants are pinned by `spec.test.ts` and the real-Docker test
  (`DOCKER_TESTS=1 pnpm test`). Names: container `pd-ws-<id>`, network `pd-net-<id>`,
  home volume `pd-home-<ownerId>` (kept on stop; LUKS-encrypted from M2).

- **Host firewall** (`infra/iptables-workspaces.sh`, Linux hosts): every workspace network's
  bridge is named `pdw<hash>` (`names.bridge`), so `-i pdw+` matches all workspace traffic.
  Workspaces can't open connections to the host, 169.254.0.0/16 (metadata), private/CGNAT ranges
  (LAN, other containers) or multicast; replies and same-bridge traffic (Caddy edge ↔ workspace)
  are allowed; public internet is allowed. Proven by `test/e2e-isolation.sh` (positive control
  without rules, blocked with rules). Re-apply after Docker restarts. Not available on Docker
  Desktop (Windows/macOS) — dev there runs without it.

- **Encrypted homes** (`apps/worker/src/storage`): `HOME_STORAGE=luks` gives each user a LUKS2
  file `<HOME_STORE_DIR>/homes/<owner>.luks` (argon2id, aes-xts-512), unlocked to
  `/dev/mapper/pdhome-<owner>` and mounted at `<dir>/mnt/<owner>` (nodev,nosuid) only while one of
  their workspaces runs, then bind-mounted to `/home/pocketdesk`. Locked when the owner's last
  workspace stops. `HOME_STORAGE=volume` (dev, Docker Desktop) is a plain, unencrypted volume.
- **Nothing outside home touches disk**: workspace containers run with a read-only root
  filesystem; `/tmp`, `/var/tmp` and `/run` are size-limited tmpfs (template `tmpMb`, charged
  to the memory limit). Templates needing big scratch set `scratchGb`: the worker creates
  `/scratch` as a per-session LUKS2 volume whose random key is zeroed right after unlocking, and
  destroys it (close, `luksErase`, delete) on stop. Needs `HOME_STORAGE=luks`.
  `infra/host-hardening.sh check|apply` turns off unencrypted swap and core dumps on the host.
  Tools that write outside `~`, `/tmp` or `/scratch` fail by design — install into `~`.
- **Burn** (`apps/web/lib/wipe`): _Burn workspace_ (type the exact name, 10 s cancellable
  countdown in the UI) stops it (destroying its scratch) and deletes it; the shared home stays.
  _Burn everything_ (type "burn everything") stops all workspaces, **deletes the wrapped home key
  first** (crypto-shred: data is unreadable from that moment even if later steps fail), then the
  worker (`POST /v1/homes/:owner/burn`, refused while any of the owner's workspaces run) records
  and `luksErase`s every key slot, overwrites the 16 MiB header with random data, runs 0–3
  optional full random passes, and deletes the file. Each burn issues a wipe certificate:
  canonical-JSON body, `sha256`, and an HMAC `signature` (key derived from `AUTH_SECRET`),
  stored in `wipe_certificate` and downloadable. There is no unconfirmed delete endpoint.
- **Recovery test** (`test/e2e-recovery.sh`, `evals/forensic-scan.sh`): the home store sits on a
  dedicated loop disk and the _raw device_ is scanned, so deleted blocks count. Raw devices are
  read with `O_DIRECT`: a cached read can be stale and hide data (this bug was found while
  writing the test). A positive control (deleted plaintext file, scanned after a cache warm-up)
  must be found, or a "0" means nothing.
- **Secrets vault** (`apps/web/lib/vault`): env-style names (no `HOME`, `PATH`, `LD_*`,
  `POCKETDESK_*`), values ≤ 4 KB, AES-256-GCM-wrapped with `VAULT_MASTER_KEY` and bound to user +
  name. The API never returns values. On start, web decrypts and sends them to the worker,
  which writes them **after** the container starts into `/run/pocketdesk` (tmpfs, 0700, uid
  1000): `env` (sourced from `~/.bashrc` via a marked hook) and `secrets/<NAME>` files. Never
  Docker env: Docker stores env in plain text in its container config on disk. Burn
  everything deletes all secrets.
- **Backups** (`apps/worker/src/storage/backup-store.ts`, LUKS homes only): when the owner's
  last workspace stops, the closed LUKS container file is backed up with restic to
  `BACKUP_REPO/homes/<owner>` (keep 3). Missing file on start → restore latest. Burn purges all
  snapshots. Backups are ciphertext under the home key, so burning the key kills them too.
  restic gets `BACKUP_PASSWORD` on stdin via `--password-command cat` (`/dev/stdin` can't be
  opened when stdin is a socket) and runs with `--quiet` so `--json` output is clean.
- **Claude calls** (`apps/web/lib/ai/claude.ts`): structured output via a forced tool call +
  zod validation, one retry that feeds the validation error back. Key: the user's vault secret
  `ANTHROPIC_API_KEY`, else the server's, else AI features are off with a clear message. Model:
  `ANTHROPIC_MODEL` (default `claude-opus-5-5`; pick a cheaper one for hosting).
- **Create from repo** (M3-T1/T2): `readRepo` (GitHub API, 60 KB cap, lockfile names only) →
  `proposeEnvironment` (repo text wrapped in `<repo_file>` tags marked UNTRUSTED, fake closing
  tags stripped) → `checkCommands` denylist (`packages/core/src/denylist.ts`) → review page
  `/new` → `POST /api/workspaces` with `repo.config`. The server re-runs the denylist on what is
  finally submitted and refuses flagged commands unless `acknowledgeFlags` is true.
- **Build + setup** (M3-T3): on start, a repo workspace's approved `aptPackages` are baked into
  `<prefix>-build/<template>:<hash>` (generated Dockerfile, numeric `USER 0:0` then `1000:1000`,
  cached, concurrent builds shared); `buildContainerSpec` only accepts those tags. Then, until it
  succeeds once, `SetupRunner` clones the repo into `~/<repo>` at the approved SHA and runs the
  approved commands via `sh -s` on stdin, streaming lines (`GET /v1/workspaces/:id/setup`). The
  web app polls, masks vault secret values in logs, and stores the last 200 lines. After a
  failure, `POST /api/workspaces/:id/fix` asks Claude for a corrected config (template fixed,
  log treated as untrusted); the user approves via `PUT .../config` (denylist re-checked).
- **Session recaps** (M3-T4): just before a running workspace stops, web calls the worker's
  `POST /v1/workspaces/:id/collect` (read-only collector script via `sh -s`: shell history, git
  state, recent files, processes; tools optional; 20 KB cap). In the background, `scrubSecrets`
  (token formats, private keys, URL/kv passwords, high-entropy strings, the user's vault values)
  runs, Claude writes {summary, stillRunning, nextSteps} via a tool call, the answer is scrubbed
  again and stored wrapped in `recap` (latest per workspace). On by default, `users.recap_enabled`
  opt-out deletes them; both burns delete them. No AI key → no recap, nothing else changes.
- **PWA** (M4-T1): `app/manifest.ts` (icons from `scripts/make-icons.py`, shortcuts New / Resume
  last → `/resume`, share target → `/new?repo=`), and a hand-written `public/sw.js` (no
  Serwist: the policy is small and must be auditable). It precaches only `/offline`, its chunks,
  icons and the manifest (fetched without cookies); `/_next/static` and `/icons` are cache-first;
  navigations are network-only with `/offline` as the fallback; `/api/*` and everything else is
  never touched. Registered only in production and never on Lab-mode sessions. Checked by
  `test/pwa-check.mjs` (Playwright, CI e2e job). Bump `VERSION` in sw.js when the policy changes.
- **Offline + push** (M4-T2): the dashboard saves the workspace list and recap summaries (never
  secrets) to IndexedDB (`lib/offline/snapshot.ts`, not in Lab mode); `/offline` shows them.
  Web Push uses VAPID via `web-push` (`lib/push`, off when `VAPID_*` is unset). Devices
  subscribe only after "this is my own device"; `push_subscription` rows die with the user;
  404/410 from the push service deletes the row. Per-type prefs in `user.push_prefs`. Senders:
  `pollSetups` + `WorkspaceService.onSetupFinished` (build), `warnBeforeStop` (5 min before the
  idle/max-runtime stop, once per deadline via `workspace.stop_warned_at`), recap ready. The SW
  only opens same-origin URLs from a notification click.
- **QR sign-in** (M4-T3): `/login/qr` on the lab computer → `POST /api/qr` (rate-limited per
  IP) returns a 128-bit request id (in the QR, only its sha256 stored) and an 8-char code, and
  sets a separate poll secret in an `HttpOnly; SameSite=Strict; Path=/api/qr` cookie. The page
  waits on SSE (`/api/qr/:id/events`). The phone (`/qr/scan`: BarcodeDetector, zxing fallback;
  or typed code) opens `/qr/approve`, which shows device, IP, time and code and warns about
  QR phishing; lab sessions can't approve. `claim` flips approved→consumed atomically (works
  once), needs the poll secret, and creates a `session` row with `lab=true`, 8 h, never
  extended, sent as its own session-only cookie (`__Host-pd-lab`) because Auth.js re-sets its
  cookie with an expiry. `lib/auth/index.ts#auth()` = Auth.js session, else Lab session
  (`session.lab`). Codes expire in 5 min. Every step is audited. `test/e2e-qr.mjs` (browsers).
- **Lab mode** (M4-T4): on for QR sign-ins, or tick "Shared computer" on the login form (the
  Auth.js session is swapped for a Lab one by `/api/lab/convert`, gated by `pd-lab-want`). Lab
  sessions: session-only HttpOnly cookie, `Cache-Control: no-store` (next.config `has` cookie),
  a non-auth `pd-lab-ui` hint cookie that sets `<html data-lab>` so the client skips IndexedDB,
  push, the service worker and the install prompt. The worker is registered only from signed-in
  pages. Workspaces started from a Lab session get `labMode` (template `labArgs`, e.g.
  code-server `--disable-file-downloads --disable-file-uploads`, plus `PD_LAB=1`); a Lab session
  only opens Lab-mode workspaces and modes never mix on a running one. Sign-out
  (`POST /api/logout`): deletes that session (the phone stays signed in), stops Lab workspaces
  in the background, sends `Clear-Site-Data`, and the page also clears the clipboard, Cache
  Storage, IndexedDB, local/session storage and service workers. Checked in `test/e2e-qr.mjs`.
  code-server can't block the browser clipboard itself; clearing it at sign-out is the mitigation.
- **MCP + OAuth** (M5-T1): the MCP server lives in web at `/mcp` (Streamable HTTP via the SDK's
  `WebStandardStreamableHTTPServerTransport`, stateful sessions in memory, `lib/mcp`), not a
  separate app, so it shares auth, DB and services. Bearer tokens only, never cookies (CORS `*`).
  `lib/oauth/oauth.ts` is a small OAuth 2.1 AS: RFC 9728 protected-resource + RFC 8414 metadata,
  RFC 7591 DCR (public clients; https, loopback http with any port, or private-use schemes),
  code + PKCE S256 only, RFC 8707 resource check, RFC 9207 `iss`, opaque hashed tokens (access
  1 h `pda_…`, refresh 30 d `pdr_…`, rotating; reuse or code replay revokes the grant), RFC 7009
  revoke. Scopes `workspaces:read` / `workspaces:act`, checked per call against the current
  token. Consent at `/oauth/authorize` (signed in, not Lab), form → `/oauth/authorize/decision`
  (same-origin, re-validated). A session is bound to the user whose token initialized it. Every
  tool call is audited (`mcp.call`, args trimmed). `test/e2e-mcp.mjs` (INSPECTOR=1 also runs the
  official MCP Inspector CLI).
- **MCP read tools** (M5-T2): `list_workspaces`, `read_file` (256 KB, binary detected),
  `list_dir`, `search_files` (fixed-string grep, skips .git/node_modules/.venv, glob allow-list),
  `get_preview_url` (the `/open` link for the user's browser); resources
  `pocketdesk://workspaces/{id}/recap` and `/setup-log`. Web → worker
  `POST /v1/workspaces/:id/files/:op` (owner + running checked). In the container one fixed
  script (`apps/worker/src/workspaces/files.ts`, path passed as an argument) resolves the path
  with `realpath -m` and refuses anything outside `/home/pocketdesk` (symlinks, `..`, absolute).
  `DockerRuntime.execCapture` runs as uid 1000 under `timeout -s KILL`, stdout/stderr capped.
  Output shown to agents is masked with the user's vault values (`WorkspaceService.maskText`).
  Tests: `lib/mcp/read-tools.test.ts` (in-memory MCP client, `lib/mcp/harness.ts`) and real
  Docker in `docker.integration.test.ts`.
- **MCP action tools** (M5-T3): `start_workspace`, `stop_workspace`, `write_file`,
  `run_command` (worker `POST /exec`: `sh -c` as uid 1000, cwd confined to home, vault env
  sourced, `timeout -s KILL`, 64 KB caps, output masked), `snapshot_workspace`,
  `list_snapshots`, `restore_snapshot`. Snapshots are tar.gz files inside the home
  (`~/.pocketdesk/snapshots`, so encrypted and burned with it; skips node_modules/.venv/.cache;
  newest 5). Each MCP session snapshots a workspace before its first write/command.
  Approvals (`lib/mcp/action-tools.ts#requireApproval`): risky commands (`lib/mcp/risk.ts` =
  core denylist + rm -r, git push/reset --hard, find -delete, /run/pocketdesk, dd/mkfs) and every
  restore need the user: MCP elicitation if the client supports it, else a `mcp_approval` row +
  push ("approval" type) + dashboard panel; the call waits 60 s, then tells the agent to retry
  with `approval_id`. An approval is bound to sha256(kind, workspace, command, cwd), single use,
  10 min. Lab sessions can't approve.
- **MCP prompts + docs** (M5-T5): prompts `resume-session` (embeds the recap) and `explain-repo`; client setup in `docs/mcp.md`.
- **MCP safety** (M5-T4): all agent-visible output masked with vault values; per-connection
  limits (120 calls/min, 30 actions/min) in the `tool()` wrapper; every call audited
  (`mcp.call` with outcome, ms, trimmed args). Dashboard "Connected AI apps"
  (`/api/connections`): disconnect one, or "Kill all agent access"; both drop live MCP
  sessions. Burn everything also revokes every connection.
- **Host install** (M6-T1/T2): `infra/host/install-host.sh` (Ubuntu 22.04/24.04, WSL2; turns
  on systemd in WSL). Docker + gVisor from signed apt repos with keys pinned by fingerprint in
  `infra/host/pins.env` (empty pin = stop and print the fingerprint), versions held and recorded
  in `/var/lib/pocketdesk/installed-versions`, images pinned to digests in `.env.host` (generated,
  0600, never regenerated). The worker runs on the host as `pocketdesk-worker.service` (root, node
  - app copied out of the worker image, no mount-namespace sandboxing so LUKS mounts reach
    Docker), bound to `172.30.99.1:4000` on the `pd-ctl` bridge; the firewall drops port 4000 from
    anywhere else. `pocketdesk.service` runs `infra/docker-compose.host.yml` via
    `infra/host/compose.sh` (postgres, migrate, web, Caddy on plain HTTP, cloudflared when
    `TUNNEL_TOKEN` is set). Cloudflare Tunnel public hostnames: app and `ws.` both →
    `http://pocketdesk-caddy:80`. `CLIENT_IP_HEADER=cf-connecting-ip` for rate limits. CI: `shell`
    (shellcheck + dry run) and `host-install` (real install on a runner). Guide: `docs/host.md`.
- **Templates** (M6-T3): `python-ds`, `node-web` (Node 22, corepack; npm/pnpm globals and caches
  in home), `rust` (toolchain read-only in the image, `CARGO_HOME` in home), `desktop` (Ubuntu
  24.04, XFCE on KasmVNC `Xvnc` started by `templates/desktop/pd-desktop` on 6901 with no auth/TLS
  because Caddy forward-auth is the only way in; VS Code, LibreOffice, GIMP). Downloaded .debs
  print their sha256 and are checked when the `*_SHA256` build arg is set. Each manifest has
  `labArgs` (code-server: no file up/downloads; desktop: `-SendCutText 0 -AcceptCutText 0`).
  `/open` uses the template's `uiPort` from the worker (cached 1 min). `test/template-smoke.mjs`
  starts a template through the real worker code and checks UI ≤ 20 s, read-only root, writable
  home and /tmp, uid 1000 (CI `templates` matrix).
- **Warm images** (M6-T4): `Warmer` checks every template image is present and runs a throwaway
  locked-down container from it (no network, read-only, uid 1000, gVisor if present) on start and
  every `WARM_INTERVAL_MINUTES` (30), so starts never pull/build and layers are cached.
  `GET /v1/warm` reports it. Per-user pre-created containers aren't possible (home mount and
  network are fixed at create time). Low bandwidth: the desktop runs KasmVNC with dynamic quality
  (4–8), 24 fps and a 1080p cap. M6-T5 (Rust worker) is deferred.
- **Demo** (M8-T3): `ALLOWED_EMAILS` (exact or `@domain`, Auth.js `signIn` callback) and `MAX_WORKSPACES_PER_USER` for a public invite-only demo. `RECORD_DIR=… test/e2e-journey.sh` records the lab PC + phone with step marks; `docs/demo/make-video.py` cuts a captioned rough cut. Shot list for the real 90 s video in `docs/demo/README.md`.
- **Release** (M8-T1): tag `vX.Y.Z` → `.github/workflows/release.yml` builds web, web-build, worker and the templates (amd64+arm64; desktop amd64), pushes to GHCR with build-provenance attestations, and publishes a release with `images.env` (every image by digest), the installer, pins, host compose, a source tarball and `SHA256SUMS`. `install-host.sh --release images.env` pulls those digests instead of building.
- **No-trace** (M7-T4): `docs/no-trace.md` checklist; audits `evals/no-trace/no-trace.sh`
  (Linux/macOS) and `no-trace.ps1` (Windows; CI parses it and runs it on planted profiles) scan
  browser profiles for the host and user canaries. `test/e2e-no-trace.mjs`: real on-disk
  Chromium profile, QR Lab sign-in, save a secret, sign out, close → 0 leftovers, 0 canary hits.
  Fixes it drove: Lab sign-out lands on `/bye` (static, no scripts, `no-store`); the manifest is
  `no-store`; `middleware.ts` marks the browser Lab on `/login/qr` (`pd-lab-ui`) and serves
  `/_next/static` + icons `no-store` to Lab browsers. Chrome's V8 code cache of the public
  bundle can't be cleared by a site: reported as a warning, as are history/metadata files.
- **Red team** (M7-T3): `evals/redteam/` corpus (45 dangerous commands incl. command
  substitution, download-then-run, script `exec(urlopen(...))`, `--no-preserve-root`, git hook
  hijack; 27 benign setup commands that must stay unflagged) and `redteam.test.ts`: malicious
  repos + a fully compromised model still can't create a workspace with an unflagged dangerous
  command; repo text can't close the `<repo_file>` tag; vault values are masked raw, base64, hex
  and URL-encoded (`maskSecrets`). Real-Docker path tricks (symlinks to /tmp and /proc/self/root,
  loops, chains, `..` games, 900-deep paths) never read a canary outside home. Masking is exact
  match only: other transforms of a secret aren't caught (agents never get secrets as input).
- **Evals** (M7-T2): `pnpm eval` (`evals/run.ts`, tsx) → `evals/results.md`. Repos: 15 public repos through readRepo → proposeEnvironment → a real worker (build, start, setup, check). Sessions: 10 recorded activities through `summarizeSession` (pure, split out of `RecapService`), scored by `scoreRecap`. Needs a real key; not run yet. CI `evals` job is manual (workflow_dispatch).
- **Journey E2E** (M7-T1): `test/e2e-journey.sh` + `test/journey.mjs` (Playwright): QR sign-in
  on a "lab PC" → new workspace from a GitHub repo → start (image build + setup) → open through
  Caddy → About tour → stop → recap → burn → Lab sign-out, headless and headed (`HEADED=1`,
  `SLOWMO`; CI uses Xvfb). Real web + worker + Docker + Caddy; GitHub and Anthropic are local
  fakes (`test/fakes/server.mjs`, via `GITHUB_API_URL` / `ANTHROPIC_BASE_URL`). Screenshots of
  each step go to `test-results/journey/` (also usable for the demo). Chrome reports
  `ERR_NETWORK_CHANGED` when Docker adds/removes a bridge on the same machine mid-request; the
  dashboard treats lost responses as "refresh and show the real state", not an error.
- **Repo tour** (M3-T5): "About" on a repo workspace calls `GET /api/workspaces/:id/tour`.
  The first call reads the repo at the pinned SHA, Claude writes up to 5 lines (`write_tour`,
  UNTRUSTED framing, lines scrubbed), and it's stored wrapped in `workspace.tour_wrapped`
  (context binds user, workspace, SHA). Later calls serve the cache; the panel is dismissible.
- **Home keys**: web creates a random 32-byte key per user, stores it wrapped (AES-256-GCM,
  `apps/web/lib/crypto/wrap.ts`, user-bound associated data) with `VAULT_MASTER_KEY` in
  `user.home_key_wrapped`, and sends it base64 to the worker only in the start request. The
  worker passes it to cryptsetup on **stdin only** (never argv) and zeroes the Buffer after use.
  Losing `VAULT_MASTER_KEY` = losing every home.

## Rules (do not break these)

1. Workspaces never get the Docker socket, `--privileged`, or host networking.
2. Containers run as non-root with all capabilities dropped and `no-new-privileges`.
3. All Claude output (configs, recaps, commands) is validated with zod and shown to the user
   before anything runs. Repo text is untrusted data, never instructions.
4. No secrets in logs, images or error messages. Vault values are injected as env at start only.
5. Encryption keys live only in memory (zero-fill Buffers after use). Never write them to disk.
6. The worker API requires the `WORKER_TOKEN` bearer token and binds to the internal network only.
7. Service workers cache the app shell only; never API responses, workspace pages or anything
   with cookies.
8. Workspace networks must keep the `pdw` bridge prefix, or the host firewall stops applying.
9. Secrets go to child processes on stdin, never in argv or env of long-lived processes. Zero key
   Buffers after use. The only host path a workspace may bind is `<dir>/mnt/<owner>`
   (enforced in `buildContainerSpec`).

## Commands

```bash
pnpm install          # install
pnpm dev              # full stack in docker compose (Postgres, MinIO, Caddy, web, worker)
pnpm dev:down         # stop it
pnpm dev:local        # web + worker on the host without Docker (for quick UI work)
pnpm lint && pnpm typecheck && pnpm test && pnpm build   # what CI runs
DOCKER_TESTS=1 pnpm test   # also run real-Docker integration tests
CADDY=caddy DATABASE_URL=... test/e2e-routing.sh     # real Caddy routing/auth end to end
CADDY=caddy DATABASE_URL=... test/e2e-lifecycle.sh   # dashboard API -> worker -> Docker, idle stop
test/e2e-isolation.sh                                # firewall proof (sudo, Linux)
test/e2e-recovery.sh                                 # forensic: nothing recoverable after burn (REQUIRE_FULL=1 in CI)
LUKS_TESTS=1 pnpm vitest run apps/worker/src/storage # real cryptsetup (sudo; full mount test needs device-mapper)
sudo infra/iptables-workspaces.sh apply|remove|status
```

## How we work

- One task from the build plan per session, on its own branch (`m1-t2-worker-start`).
- Plan first, then build. Stop when the task's "Done when" checks pass.
- Every task adds or updates tests. CI must be green before merging to `main`.
- Update this file when an architecture decision or rule changes.
