# Changelog

## v0.1.0

First release.

- Workspaces in the browser: python-ds, node-web, rust and an XFCE desktop (KasmVNC, VS Code,
  LibreOffice, GIMP). Hardened containers (read-only root, no capabilities, gVisor), a firewall
  per workspace, two origins with forward-auth.
- QR sign-in from your phone and Lab mode for shared computers. Sign-out wipes the browser; an
  automated audit of a real Chrome profile finds 0 leftovers.
- Claude:
  - proposes a repo's setup (you approve every command; risky ones are flagged);
  - suggests fixes when setup fails;
  - gives a 5-line repo tour;
  - writes session recaps with secrets scrubbed.
- Encrypted homes (LUKS2, per-user keys), a secrets vault, encrypted backups, and Burn with
  crypto-shredding and signed wipe certificates.
- Bring your own AI: a remote MCP server with OAuth 2.1, read and action tools, snapshots, human
  approvals (elicitation or push), secret masking, audit, and a kill switch.
- Installable PWA with an offline screen and Web Push.
- One-command host install for Ubuntu and WSL2, with Cloudflare Tunnel; release images with
  provenance.
- Tests:
  - about 400 unit tests;
  - real-Docker integration tests;
  - end-to-end lifecycle, routing, isolation, recovery, PWA, QR, MCP and journey tests;
  - a red-team suite and evals.
