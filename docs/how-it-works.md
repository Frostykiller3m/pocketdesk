# How Pocketdesk works

This is the end-to-end tour: what runs where, what happens when you sign in, start a workspace,
stop it and burn it, and how each promise is kept and tested. For depth on a single topic, follow
the links: [SECURITY.md](../SECURITY.md) (threat model and limits), [host.md](host.md)
(installing), [mcp.md](mcp.md) (bring your own AI), [no-trace.md](no-trace.md) (shared computers).
Design decisions and the rules that must not break are in [CLAUDE.md](../CLAUDE.md).

## The pieces

```mermaid
flowchart LR
  B[Browser<br/>lab PC or phone] -->|HTTPS| T[Cloudflare Tunnel<br/>or local Caddy TLS]
  T --> C[Caddy<br/>edge + forward auth]
  C -->|app origin| W[web<br/>Next.js PWA, API,<br/>OAuth, MCP]
  C -->|workspace origin<br/>/ws/&lt;id&gt;/| WS[workspace container<br/>code-server or KasmVNC]
  W --> DB[(Postgres)]
  W -->|WORKER_TOKEN, control bridge only| K[worker<br/>Fastify, root on the host]
  K -->|Docker socket| D[Docker + gVisor]
  D --> WS
  K --> L[LUKS2 home files<br/>+ restic backups]
  W --> A[Claude API<br/>optional]
```

| Part      | Where              | Job                                                                                                    |
| --------- | ------------------ | ------------------------------------------------------------------------------------------------------ |
| web       | `apps/web`         | Everything a user or AI client talks to: dashboard, sign-in, API, OAuth server, MCP server at `/mcp`.  |
| worker    | `apps/worker`      | The only thing that touches Docker, cryptsetup and disks. Internal: never reachable from the internet. |
| Caddy     | `infra/Caddyfile`  | The single entry point. Routes the two origins and asks web "may this request reach this workspace?"   |
| Postgres  | compose            | Users, sessions, workspaces, wrapped keys, vault, audit log, certificates.                             |
| core      | `packages/core`    | Shared zod schemas, the risky-command denylist, the secret scrubber.                                   |
| templates | `templates/<name>` | One `Dockerfile` + `pocketdesk.json` per workspace type.                                               |

**web is the source of truth** for what exists and who owns it. The worker does what web asks,
checks a bearer token on every call, and keeps no user records of its own.

### Two origins

The app lives on `PUBLIC_HOST` (for example `pd.example.com`). Workspaces live on
`WORKSPACE_HOST` (`ws.pd.example.com`) under `/ws/<id>/`. Code running inside a workspace (a
dev server, a notebook, anything a repo ships) runs on a different origin from the app. So it
can't read the app's cookies or call its API as you. It's one extra hostname, no wildcard
certificate, so it still works on free tunnel URLs.

## Signing in

There are three ways in, all ending in a **database session**, not a JWT, so signing out is enforced on the server.

- **Magic link.** Enter an email and click the link. In development (and on a single-user host with
  `EMAIL_DEV_LOG=1`) the link is printed to the web log instead of being emailed.
- **GitHub OAuth**, when `GITHUB_ID`/`GITHUB_SECRET` are set.
- **QR sign-in** for shared computers:

```mermaid
sequenceDiagram
  participant Lab as Lab PC (/login/qr)
  participant Web as web
  participant Phone as Your phone (signed in)
  Lab->>Web: POST /api/qr
  Web-->>Lab: QR (128-bit id) + 8-char code + poll-secret cookie
  Lab->>Web: wait on SSE /api/qr/:id/events
  Phone->>Web: scan, open /qr/approve (shows device, IP, time, code)
  Phone->>Web: Approve
  Web-->>Lab: approved
  Lab->>Web: claim (needs the poll secret, works once)
  Web-->>Lab: Lab session cookie (session-only, 8 h, never extended)
```

**Lab mode** is on for QR sign-ins, or when you tick "Shared computer".

- Lab sessions are session-only cookies, every page is `no-store`, and the browser gets no
  IndexedDB snapshot, push, service worker or install prompt.
- Workspaces started from Lab mode disable file up/downloads (code-server) or clipboard sharing
  (desktop).
- Signing out deletes that session, stops Lab workspaces, sends `Clear-Site-Data`, and clears the
  clipboard and storage.

An automated audit of a real Chrome profile finds nothing left: see [no-trace.md](no-trace.md).

Every auth event is written to `audit_log`.

## A workspace's life

```mermaid
stateDiagram-v2
  [*] --> stopped: create
  stopped --> starting: start
  starting --> running: container up, home unlocked
  starting --> error: user-safe lastError
  running --> stopping: stop / idle 30 min / 8 h max / sign-out (Lab)
  stopping --> stopped: recap collected, home locked, backup taken
  stopped --> [*]: Burn workspace
```

`WorkspaceService` (`apps/web/lib/workspaces`) owns these transitions, with ownership checks and an
audit entry for each. `reconcile` repairs records whose container vanished (host reboot, crash).

### Start

1. web checks the session, ownership and the per-user limit, then calls the worker
   `POST /v1/workspaces/:id/start` with the template, the user's **home key** (unwrapped from
   `VAULT_MASTER_KEY` just for this request) and the decrypted vault secrets.
2. The worker unlocks the user's home:
   - **Production** (`HOME_STORAGE=luks`): `<HOME_STORE_DIR>/homes/<owner>.luks`, a LUKS2 file
     (argon2id, aes-xts-512). The key goes to `cryptsetup` on stdin, never argv, and the Buffer is
     zeroed afterwards. If the file is missing, the latest restic backup is restored first.
   - **Dev** (`HOME_STORAGE=volume`): a plain Docker volume, not encrypted. It exists so the app can
     run on Docker Desktop.
3. `buildContainerSpec` (`apps/worker/src/workspaces/spec.ts`) produces the container. Its
   invariants are pinned by tests:
   - non-root uid 1000, all capabilities dropped, `no-new-privileges`, gVisor (`runsc`) when installed;
   - read-only root filesystem, size-limited tmpfs for `/tmp`, `/var/tmp` and `/run`;
   - its own network `pd-net-<id>` on a bridge named `pdw<hash>`, which the host firewall
     (`infra/iptables-workspaces.sh`) uses to block the host, LAN, other containers and cloud metadata;
   - the only host path it can bind is the user's unlocked home mount;
   - no Docker socket, no `--privileged`, no host networking. Ever.
4. Secrets are written **after** the container starts, into `/run/pocketdesk` (tmpfs, 0700): an
   `env` file sourced by the shell and one file per secret. They never go in Docker env, which
   Docker stores in plain text on disk.
5. The worker connects Caddy to the workspace network, so Caddy is the only way in.

Template images are built ahead of time. The `Warmer` checks every 30 min that they're present and
runs a throwaway locked-down container from each, so a start never has to pull or build.

### Opening it in the browser

```mermaid
sequenceDiagram
  participant B as Browser
  participant App as App origin (web)
  participant WS as Workspace origin (Caddy)
  participant Auth as web /api/ws-auth
  B->>App: GET /api/workspaces/:id/open
  App-->>B: 303 to ws origin /pd-claim?t=signed token (60 s)
  B->>WS: /pd-claim?t=...
  WS-->>B: HttpOnly cookie pdws, Path=/ws/<id>/, 303 in
  B->>WS: GET /ws/<id>/...
  WS->>Auth: forward_auth (token matches path? live session? owner? running?)
  Auth-->>WS: 200 + X-Pocketdesk-Upstream: pd-ws-<id>:<port>
  WS-->>B: proxied to the container, /ws/<id> prefix stripped
```

- `/api/ws-auth` caches its answer for 15 s. So when you sign out (which revokes all your
  sessions), workspace access ends within 15 s.
- Clients can't spoof the upstream header: Caddy deletes it before asking.
- Each `ws-auth` call also feeds the `ActivityTracker`. A reaper in web stops workspaces idle for
  `IDLE_MINUTES` (30) or running longer than `MAX_RUNTIME_HOURS` (8), with a push warning 5 minutes
  before.

### Stop

1. web asks the worker to `collect` a read-only snapshot of the session:
   shell history, git state, recent files and processes, capped at 20 KB.
2. The worker stops and removes the container, disconnects Caddy, deletes the network and
   destroys any per-session `/scratch` volume. That volume is LUKS with a random key that was zeroed
   right after unlocking, and stopping it runs `luksErase` and deletes the file.
3. If this was your last running workspace, your home is unmounted and locked. The closed (still
   encrypted) file is then backed up with restic, keeping the newest 3.
4. In the background, the recap is made:
   - the collected text is scrubbed of secrets: token formats, keys, passwords, high-entropy
     strings and your vault values;
   - Claude writes "summary / still running / next steps", and that answer is scrubbed again;
   - the result is stored encrypted.

   With no AI key there's no recap, and nothing else about stopping changes.

### Burn

There are two burns, and neither can run without confirmation. There is no unconfirmed delete endpoint.

- **Burn workspace:** type the exact name, then wait out a 10 s countdown you can cancel. This stops and deletes the workspace; your shared home stays.
- **Burn everything:** type "burn everything". web stops every workspace, then **deletes your wrapped home key first**. From that moment the data is unreadable ciphertext, even if a later step fails. This is crypto-shredding. Then the worker:
  1. records the key slots and `luksErase`s them;
  2. overwrites the 16 MiB LUKS header with random data;
  3. optionally runs 0–3 full random passes;
  4. deletes the file and purges every backup snapshot.

  Vault secrets and recaps are deleted and every MCP connection is revoked.

Each burn issues a **wipe certificate**: a canonical-JSON body with a sha256 and an HMAC
signature, stored and downloadable. Why crypto-shredding beats overwriting on SSDs and copy-on-write
filesystems is explained in [SECURITY.md](../SECURITY.md#3-wipe-crypto-shredding).

## Keys and secrets

| What                | Where it lives                                                                  | Who can read it                                    |
| ------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------- |
| `VAULT_MASTER_KEY`  | `.env` / `.env.host` (0600), back it up                                         | web process                                        |
| Home key (per user) | `user.home_key_wrapped`, AES-256-GCM under the master key, bound to the user id | web, unwrapped per start; worker in memory only    |
| Vault secrets       | vault table, AES-256-GCM, bound to user + name                                  | web decrypts at start; workspace `/run/pocketdesk` |
| `WORKER_TOKEN`      | env of web and worker                                                           | the two services                                   |
| `AUTH_SECRET`       | env of web                                                                      | Auth.js, workspace tokens, certificate HMAC        |

The API never returns secret values. Text shown to AI agents is masked with your vault values,
including raw, base64, hex and URL-encoded forms. **Losing `VAULT_MASTER_KEY` means losing every
home**, by design.

## Claude in the loop

All Claude calls go through `apps/web/lib/ai/claude.ts`:

- **Structured output:** a forced tool call, validated with zod, with one retry that feeds the
  validation error back.
- **Key:** your vault secret `ANTHROPIC_API_KEY`, else the server's. With neither, the AI features
  switch off with a clear message and nothing else changes.

| Feature              | What happens                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New from GitHub repo | `readRepo` (GitHub API, 60 KB cap) → Claude proposes a template, apt packages, setup commands and ports → the denylist flags risky commands → you review and edit on `/new` → the server re-checks what you submit. |
| Build + setup        | On first start, approved apt packages are baked into a cached image. Then the repo is cloned at the approved commit and your approved commands run, streamed to the dashboard with secret values masked.            |
| Fix with Claude      | After a failed setup, Claude proposes a corrected config from the log. You approve it, and the denylist runs again.                                                                                                 |
| About                | A 5-line tour of the repo at the pinned commit, cached encrypted.                                                                                                                                                   |
| Recaps               | Described under [Stop](#stop). Opt out in settings; both burns delete recaps.                                                                                                                                       |

Repo text is wrapped in `<repo_file>` tags and marked UNTRUSTED, and fake closing tags are stripped.
The red-team corpus (`evals/redteam`) checks that even a fully compromised model can't get an
unflagged dangerous command into a workspace.

## Bring your own AI (MCP)

The MCP server is part of web, at `/mcp` (Streamable HTTP). It uses web's auth, database and
services.

- **Auth:** web is also a small OAuth 2.1 authorization server: dynamic client registration,
  PKCE S256, resource indicators, rotating refresh tokens, revocation. Clients send bearer tokens,
  never cookies.
- **Scopes:** `workspaces:read` and `workspaces:act`, checked on every call.

Tools:

- **Read:** list workspaces, read/list/search files, get the preview link. Paths are confined to
  `/home/pocketdesk` by a fixed script inside the container.
- **Act:** start/stop, write a file, run a command, snapshot/restore.

Safety:

- Each MCP session snapshots a workspace before its first write.
- Risky commands and every restore need your approval: in the client if it supports elicitation,
  otherwise as a push to your phone plus a dashboard panel.
- Limits: 120 calls/min and 30 actions/min per connection.
- Every call is audited.
- "Kill all agent access" on the dashboard drops everything at once.

Setup for each client is in [mcp.md](mcp.md).

## PWA, offline and push

- **Service worker** (`apps/web/public/sw.js`, hand-written so it stays auditable). It caches only
  the app shell: `/offline`, static chunks, icons and the manifest. It never caches `/api`,
  workspace pages or anything with cookies. It's never registered in Lab mode.
- **Offline view:** on your own device, the dashboard keeps the workspace list and recap
  summaries (never secrets) in IndexedDB for `/offline`.
- **Web Push** (VAPID, optional). It's sent for:
  - setup finished;
  - 5 minutes before an idle or max-runtime stop;
  - recap ready;
  - MCP approval requests.

  Devices subscribe only after you confirm "this is my own device".

## Where it runs

| Setup                                        | Homes                     | Firewall              | gVisor | Use                                |
| -------------------------------------------- | ------------------------- | --------------------- | ------ | ---------------------------------- |
| `pnpm dev` (Docker Desktop or Linux)         | plain volume, unencrypted | no (Docker Desktop)   | no     | UI and feature work                |
| `install-host.sh` (Ubuntu 22.04/24.04, WSL2) | LUKS2 + restic backups    | `pocketdesk-firewall` | yes    | real use, behind Cloudflare Tunnel |

The host installer verifies the Docker and gVisor apt keys against fingerprints pinned in
`infra/host/pins.env` and holds the package versions. It pins every container image to a digest
in `.env.host`. The worker runs as a systemd service on the host (it needs cryptsetup and the Docker
socket), bound to the internal `pd-ctl` bridge; the firewall drops its port from anywhere else.
Tagged releases publish prebuilt multi-arch images with build provenance
(`install-host.sh --release images.env`). Step by step: [host.md](host.md).

### Running it locally

```bash
corepack enable && pnpm install
cp .env.example .env
pnpm dev                                        # Postgres, worker, web, Caddy
docker build -t pocketdesk/python-ds templates/python-ds   # once per template you want
```

Open <https://pocketdesk.localhost> and accept Caddy's local certificate. Sign in with any email;
the link is in `docker compose -f infra/docker-compose.dev.yml logs web | grep callback`. Stop with
`pnpm dev:down` (add `-v` to the compose `down` to also drop the database).

## How it's tested

| Layer          | What                                                                                                                                                        | Where                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Unit           | ~400 tests: schemas, services, OAuth, MCP tools, denylist, scrubber, container spec invariants (PGlite DB)                                                  | `pnpm test`                                    |
| Real Docker    | Hardened containers, secrets in RAM only, file-tool path tricks, snapshots, image build + setup                                                             | `DOCKER_TESTS=1`, CI `docker`                  |
| Encryption     | Real LUKS2 format/unlock/lock, ciphertext at rest, burn, scratch volumes, restic round trip                                                                 | CI `luks` (ubuntu-latest + 24.04)              |
| Forensics      | Write a marker, stop, burn, then scan the **raw disk** with O_DIRECT (incl. deleted blocks) and Docker's data root. A positive control must be found first. | `test/e2e-recovery.sh`, CI `recovery`          |
| Isolation      | Firewall proof with a positive control: host, metadata, LAN and other workspaces blocked; internet allowed                                                  | `test/e2e-isolation.sh`, CI `e2e`              |
| Routing + life | Real Caddy + web + worker + Postgres: forward auth, cookie scoping, start/stop/idle/burn, certificates                                                      | `test/e2e-routing.sh`, `test/e2e-lifecycle.sh` |
| Browser        | PWA policy, QR + Lab mode, MCP/OAuth (incl. the official Inspector), no-trace on a real Chrome profile, full journey headless and headed                    | `test/*.mjs`, CI `e2e`                         |
| Installer      | The real `install-host.sh` on a fresh runner, gVisor through the pinned key, app answers through Caddy, worker unreachable from outside                     | CI `host-install`                              |
| Templates      | Every template built and started exactly like the worker does: UI within 20 s, read-only root, uid 1000                                                     | CI `templates`                                 |
| AI quality     | 15 repos and 10 sessions with a real model                                                                                                                  | `pnpm eval` (manual, needs a key)              |

CI runs all of this on every push and pull request. The jobs that touch the host (luks, recovery,
e2e) run on both the newest Ubuntu runner and 24.04.
