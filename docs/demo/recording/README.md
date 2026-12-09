# Demo recording

`pocketdesk-demo.mp4` (79 s, 1080p) and `screenshots/` come from a recorded run of the end-to-end
journey (`RECORD_DIR=... SLOWMO=350 test/e2e-journey.sh`, then `docs/demo/make-video.py`), run on
WSL2 Ubuntu 24.04. All 12 steps passed.

GitHub and Claude are local stand-ins in this run (`test/fakes`), so the proposal, tour and recap
text is canned, and the "workspace" is a bare test page.

| Step | Screenshot |
| ---- | ---------- |
| QR sign-in on the lab PC | ![](screenshots/01-qr.png) |
| Approve on the phone | ![](screenshots/02-phone-approve.png) |
| Dashboard in Lab mode | ![](screenshots/03-dashboard-lab.png) |
| Claude proposes the setup | ![](screenshots/04-proposal.png) |
| Workspace running | ![](screenshots/05-running.png) |
| Workspace opened | ![](screenshots/06-workspace.png) |
| Repo tour | ![](screenshots/07-tour.png) |
| Recap | ![](screenshots/08-recap.png) |
| Burned | ![](screenshots/09-burned.png) |
| Signed out | ![](screenshots/10-signed-out.png) |
