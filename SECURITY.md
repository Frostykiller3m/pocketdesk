# Security

Pocketdesk makes three promises:

1. Your workspace can't reach anything it shouldn't.
2. A shared computer keeps nothing of yours.
3. When you burn your data, it's gone, including from backups and from the disk.

This page explains how each is kept, how it's tested, and where the limits are.

**Reporting a vulnerability:** open a private security advisory on the GitHub repo (Security →
Report a vulnerability). Please don't open a public issue.

## Trust model

- **The host is yours.** Pocketdesk is self-hosted: whoever has root on the host can, while a
  workspace runs, see its memory and its unlocked home. Encryption at rest protects a stopped
  workspace, a stolen disk, backups, and data after Burn. It doesn't protect against the host's
  owner while you're working.
- **The lab computer is not trusted.** Assume someone else uses it after you and may look at the
  disk.
- **Repos and AI output are not trusted.** Repo files, model output and MCP clients are treated
  as data that may be hostile.

## 1. Isolation

| Layer     | What                                                                                                                                                                              |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Container | uid 1000, every capability dropped, `no-new-privileges`, read-only root filesystem, size-limited tmpfs, CPU/memory/PID limits, core dumps off, gVisor (`runsc`) when installed    |
| Network   | one bridge per workspace; a host firewall drops traffic to the host itself, cloud metadata (169.254.0.0/16), private and CGNAT ranges (your LAN), and multicast                   |
| Origins   | the app and workspaces are separate origins (`pd.…` / `ws.…`), so workspace code can't read app cookies or call the app's API                                                     |
| Access    | every workspace request goes through Caddy `forward_auth`: an HMAC token bound to user, workspace and port, in a path-scoped cookie; Caddy strips any client-sent upstream header |
| Worker    | the only component with the Docker socket. Internal only: bound to a private bridge, firewalled, bearer token                                                                     |
| Secrets   | written after start into RAM (`/run/pocketdesk`, 0700), never into Docker's container config (which Docker keeps on disk)                                                         |

Tests: `test/e2e-isolation.sh` runs an isolation probe inside a workspace. As a positive
control it reaches everything with the firewall off; with the firewall on it must reach nothing.
CI also checks the hardened container settings (`docker.integration.test.ts`, `spec.test.ts`) and
that every template works with a read-only root (`test/template-smoke.mjs`).

## 2. Nothing left on shared computers (Lab mode)

QR sign-in gives the lab computer a **Lab-mode** session:

- a session-only, HttpOnly cookie that is never extended;
- pages and app scripts sent with `no-store`;
- no service worker, IndexedDB, push or install prompt.

The sign-in itself can't be stolen by looking at the QR code. The QR holds a 128-bit request id
(only its hash is stored); the lab browser also holds a separate poll secret in a cookie. A code
works once, expires in 5 minutes, and is rate-limited and audited. The phone shows the device,
IP and code so you can spot QR phishing.

**Sign out and wipe this browser** does the following:

- revokes the session and stops your Lab workspaces;
- sends `Clear-Site-Data: "cache", "cookies", "storage"`;
- clears the clipboard, Cache Storage, IndexedDB, local/session storage and service workers;
- lands on a static page that runs no scripts and is never cached.

Tested by `test/e2e-no-trace.mjs`. It uses a real Chrome profile on disk: QR sign-in, save a
secret, sign out, close the browser, then scan every profile file. **0 leftovers**, and the user's
email, secret name and secret value appear nowhere. Browser history and Chrome's compiled copy of
the public app code remain; no website can remove those (use a Guest/InPrivate window). See
[docs/no-trace.md](docs/no-trace.md) and the Windows audit script.

## 3. Wipe: crypto-shredding

### Design

- Each user's home is a **LUKS2** file (argon2id, aes-xts-512). Its key is random per user and
  stored only **wrapped** (AES-256-GCM under `VAULT_MASTER_KEY`, bound to the user). Keys reach
  `cryptsetup` on stdin only.
- Homes are unlocked only while one of your workspaces runs. Big scratch space is a separate
  LUKS volume per session; its random key is zeroed right after unlocking and the volume is
  destroyed on stop.
- **Burn everything** works in this order:
  1. **Delete the wrapped home key first.** From that moment the data can't be decrypted, even if
     a later step fails.
  2. `luksErase` every key slot.
  3. Overwrite the 16 MiB LUKS header with random data.
  4. Optionally make 1–3 full random passes.
  5. Delete the file and purge the backups.
- Backups are restic snapshots of the _closed, encrypted_ container. Once the key is gone they're
  unreadable too.
- Every burn issues a **wipe certificate**: canonical JSON, its sha256, and an HMAC signature.

### Why crypto-shredding instead of overwriting

On SSDs and NVMe drives, overwriting a file doesn't reliably overwrite the flash cells that held
it:

- the controller remaps writes (wear levelling);
- it keeps spare blocks (over-provisioning);
- TRIM leaves old pages for garbage collection at some later time.

Filesystems with copy-on-write and journals keep other copies too. NIST SP 800-88 recognises
**cryptographic erase** for exactly this reason. If everything ever written was encrypted, and the
key is destroyed, every stray copy is noise. That includes backups, snapshots and remapped blocks.
The optional overwrite passes are still there for spinning disks and peace of mind.

### Tested

`test/e2e-recovery.sh` (CI job `recovery`) puts the home store on a dedicated loop disk. It
writes known plaintext, burns, and then scans the **raw device** with `O_DIRECT` reads (a cached
read can hide data). A positive control, a deleted plaintext file that must be found, makes sure
"0 matches" means something.

## 4. Claude and repos

- Repo files go to Claude inside `<repo_file>` tags marked UNTRUSTED DATA. Closing tags inside
  files are escaped, so a file can't break out and pose as instructions.
- Claude's output is a forced tool call validated with zod. Anything else is rejected and retried
  once.
- **Nothing Claude proposes runs until you approve it.** Every command is checked against a
  denylist, both when proposed and again on the server when the workspace is created. The
  denylist covers:
  - pipe-to-shell and download-then-run;
  - encoded payloads;
  - sudo;
  - deleting or writing outside home;
  - reverse shells and crypto miners;
  - credential reads and secret exfiltration;
  - git hijacking.

  Flagged commands need an explicit acknowledgement.

- Red team (`evals/redteam/`): 45 attack commands are all flagged, and 27 normal setup commands
  are not. With malicious repos and a **fully compromised model**, a workspace with an unflagged
  dangerous command still can't be created.
- Recaps: activity is scrubbed (token formats, private keys, URL passwords, high-entropy strings,
  your vault values) before it goes to Claude, and the answer is scrubbed again.

## 5. Bring your own AI (MCP)

- OAuth 2.1 with:
  - PKCE (S256 only);
  - dynamic client registration (public clients, restricted redirect URIs);
  - resource indicators;
  - opaque hashed tokens (1 h access, rotating 30-day refresh). Reusing a refresh token or
    replaying a code revokes the connection.
- Consent shows the app, where it redirects, and the scopes (`workspaces:read` /
  `workspaces:act`). Lab sessions can't connect apps or approve actions.
- File tools resolve paths **inside the container** with `realpath` (symlinks followed) and must
  stay in `/home/pocketdesk`. Real-Docker tests try `..`, absolute paths, symlinks to `/tmp` and
  `/proc/self/root`, loops, chains and 900-level paths against a canary outside home. None reads
  it.
- Commands run as the workspace user, time- and output-capped.
- Risky actions need you to approve:
  - deleting folders;
  - `git push` and `reset --hard`;
  - downloads into a shell;
  - reading the secrets file;
  - every snapshot restore.

  You're asked through MCP elicitation, or the dashboard plus a push notification. An approval
  covers one exact action, once, for 10 minutes.

- Before an AI app's first change in a session, the workspace is snapshotted (inside your
  encrypted home).
- Everything an AI app gets back has your vault values masked, raw and base64/hex/URL-encoded.
  Per-connection rate limits apply. Every call is audited. **Kill all agent access** revokes
  everything at once.

## Known limits

- The host owner can see running workspaces (see Trust model).
- Secret masking catches exact values and common encodings, not arbitrary transformations.
  Agents never receive secrets as input; masking is the second line.
- code-server can't block the browser clipboard. Lab sign-out clears it; on Windows, clear
  clipboard history (Win+V) by hand. Desktop workspaces in Lab mode disable the clipboard.
- The risky-command denylist is a review aid, not a sandbox. The container and firewall are the
  sandbox.
- Wipe certificates are signed with a server key. They prove what this server recorded; they
  aren't third-party attestations.
