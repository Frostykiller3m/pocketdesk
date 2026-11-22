# Submission draft: Pocketdesk

_Edit freely: fill in the links once the repo is public and the video is recorded._

**Name:** Pocketdesk
**One line:** Your workspace on any computer: sign in with your phone, code in the browser, leave
nothing behind.
**Links:** repo `https://github.com/<you>/pocketdesk` · video `<link>` · demo `<link>` (invite-only)

## The problem

Students work on lab and library computers they don't own. Each session means installing tools,
cloning repos and typing passwords on a shared machine, and then trusting that nothing stays
behind: browser data, tokens, files. Cloud IDEs help with setup but not with the "nothing left on
this computer" part, and they cost money.

## What I built

A self-hosted workspace PWA. On a lab PC you scan a QR code with your phone and approve. You get
VS Code or a full Linux desktop in the browser, running in a locked-down container on your own
home PC (free, through Cloudflare Tunnel). When you sign out, the browser is wiped. An automated
audit of a real Chrome profile finds 0 leftovers.

## How Claude is used

- **Setup from a repo:** Claude reads a GitHub repo as untrusted data and proposes packages, setup
  commands and ports. Nothing runs until the user approves. Every command is checked against a
  denylist, both when proposed and again on the server. Red team: with malicious repos and a fully
  compromised model, no dangerous command gets through unflagged.
- **Fix with Claude** when a setup fails, a **5-line repo tour**, and **session recaps** ("where you
  left off"). Secrets are scrubbed before and after the model sees anything.
- **Bring your own AI:** Pocketdesk is a remote MCP server with OAuth 2.1, so Claude Desktop or
  Claude Code can work in your workspaces. Risky actions need the human's approval, through MCP
  elicitation or a push to the phone. The workspace is snapshotted before the first change, and
  secrets are never returned to the AI.

## Security

Containers run with a read-only root, no capabilities and gVisor. A firewall keeps them off your
LAN, and the app and the workspaces live on separate origins. Homes are LUKS2-encrypted with a key
per user, and Burn destroys the key first (crypto-shredding). A forensic test scans the raw disk
afterwards. Details and known limits: SECURITY.md.

## How it was built and tested

I built it in <N weeks> with Claude (Cowork and Claude Code), following a milestone plan
(docs/BUILD_PLAN.md). Testing:

- about 400 unit tests;
- real-Docker tests;
- end-to-end tests for lifecycle, isolation, raw-disk recovery, PWA, QR, MCP (with the official
  MCP Inspector) and the full journey in a browser;
- evals of Claude's repo setups and recaps;
- a red-team suite.

## What I learned

<!-- 2–4 sentences in your own words: e.g. a site can't clear Chrome's code cache; SSDs make
overwriting unreliable, so destroy the key instead; treat model output like user input. -->
