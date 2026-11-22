# Demo

## Rough cut (automated)

`make-video.py` cuts a captioned ~75 s video out of a recorded run of the end-to-end journey:

```bash
RECORD_DIR=/tmp/demo-rec SLOWMO=350 test/e2e-journey.sh
python3 docs/demo/make-video.py /tmp/demo-rec demo.mp4            # --frames: one PNG per scene first
```

It's real footage of the app, but with stand-ins for GitHub and Claude and a bare test page as the
"workspace". Use it as a storyboard. The submission video should be recorded on a real host.

## The 90-second video (record on a real host)

Set up first:

- a host with a domain and tunnel ([docs/host.md](../host.md));
- `ANTHROPIC_API_KEY`;
- the real templates built;
- your phone signed in;
- Claude Desktop connected to `/mcp` ([docs/mcp.md](../mcp.md)).

Record the screen at 1080p and the phone with its own screen recorder.

| Time  | Shot                                                                                                                | Say / caption                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 0–6   | A lab PC, browser on `/login/qr`                                                                                    | "Any computer. No password typed."                                            |
| 6–14  | Phone: Pocketdesk → Scan → Approve; the lab PC jumps to the dashboard                                               | "Approve on your phone. This browser is in Lab mode."                         |
| 14–28 | New from GitHub repo → paste a real repo → Claude's proposal (show a flagged command if the repo has one)           | "Claude reads the repo and proposes the setup. Nothing runs until I approve." |
| 28–38 | Start → setup log → Open → VS Code with the repo, run it                                                            | "Isolated container, its own origin."                                         |
| 38–52 | Claude Desktop: "what's in my thesis workspace? run the tests" → a risky command triggers the approval on the phone | "Bring your own AI over MCP. Risky actions ask me first."                     |
| 52–60 | Stop → phone notification "Recap ready" → recap on the phone                                                        | "Where I left off, secrets scrubbed."                                         |
| 60–75 | Burn everything → certificate → terminal: `test/e2e-recovery.sh` scanning the raw disk: 0 matches                   | "Key destroyed first. Nothing recoverable, even from the raw disk."           |
| 75–90 | Lab PC: Sign out and wipe → run `no-trace.ps1`: OK, 0 leftovers                                                     | "Leaves nothing behind."                                                      |

## Public demo settings (invite-only, with limits)

Add to `.env.host`:

```ini
ALLOWED_EMAILS=you@example.com,@youruni.edu   # invite-only: exact addresses or whole domains
MAX_WORKSPACES_PER_USER=2
IDLE_MINUTES=15
MAX_RUNTIME_HOURS=2
# ANTHROPIC_MODEL=<a cheaper model id from docs.claude.com/en/docs/about-claude/models>
```

Users can also bring their own key (vault secret `ANTHROPIC_API_KEY`). Per-workspace CPU and
memory limits come from each template's `limits`. Leave `HOME_STORAGE=luks` on.
