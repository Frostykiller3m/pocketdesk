#!/usr/bin/env python3
"""Rough-cut demo video from a recorded journey.

  RECORD_DIR=/tmp/demo-rec SLOWMO=350 test/e2e-journey.sh     # records lab.webm, phone.webm, marks.json
  python3 docs/demo/make-video.py /tmp/demo-rec out.mp4 [--frames]

Each scene cuts its step out of the lab-PC recording (by the step marks), speeds up waits, holds
the last frame long enough to read, and puts a caption above it. --frames writes one PNG per scene
(the busiest moment) instead of the video, to check the layout first.
"""
import json
import os
import subprocess
import sys
import tempfile

REC, OUT = sys.argv[1], sys.argv[2]
FRAMES = "--frames" in sys.argv
W, H, FPS = 1920, 1080, 30
BOLD = "/usr/share/fonts/opentype/inter/Inter-SemiBold.otf"
REG = "/usr/share/fonts/opentype/inter/Inter-Regular.otf"
BG = "0xF4F4F5"
ENC = ["-c:v", "libx264", "-crf", "20", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-r", str(FPS)]

marks = json.load(open(os.path.join(REC, "marks.json")))
def at(prefix, phase):
    return next(m["t"] for m in marks if m["name"].startswith(prefix) and m["phase"] == phase)

tmp = tempfile.mkdtemp(prefix="pd-video-")

def txt(text):
    f = tempfile.NamedTemporaryFile("w", suffix=".txt", dir=tmp, delete=False)
    f.write(text)
    f.close()
    return f.name

def caption(step, title, sub):
    """Two drawtext lines on the top bar."""
    parts = []
    if step:
        parts.append(f"drawtext=fontfile={BOLD}:textfile={txt(step)}:x=80:y=46:fontsize=30:fontcolor=0x71717A")
    parts.append(f"drawtext=fontfile={BOLD}:textfile={txt(title)}:x={80 if not step else 150}:y=40:fontsize=40:fontcolor=0x18181B")
    if sub:
        parts.append(f"drawtext=fontfile={REG}:textfile={txt(sub)}:x={80 if not step else 150}:y=96:fontsize=28:fontcolor=0x52525B")
    return ",".join(parts)

def run(args):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], check=True)

def card(name, lines, dur):
    """A title/end card: big line, then smaller ones."""
    vf = [f"color=c=0x18181B:s={W}x{H}:r={FPS}:d={dur}"]
    y = 380
    for i, line in enumerate(lines):
        size, font, color = (88, BOLD, "white") if i == 0 else ((40, REG, "0xD4D4D8") if i == 1 else (28, REG, "0x A1A1AA".replace(" ", "")))
        vf.append(f"drawtext=fontfile={font}:textfile={txt(line)}:x=(w-text_w)/2:y={y}:fontsize={size}:fontcolor={color}")
        y += 130 if i == 0 else 62
    graph = vf[0] + "," + ",".join(vf[1:]) + f",fade=t=in:st=0:d=0.4,fade=t=out:st={dur-0.4}:d=0.4"
    out = os.path.join(tmp, f"{name}.mp4")
    if FRAMES:
        run(["-f", "lavfi", "-i", graph, "-frames:v", "1", "-ss", str(dur / 2), OUT.replace(".mp4", f"-{name}.png")])
        return None
    run(["-f", "lavfi", "-i", graph, *ENC, out + ".part.mp4"])
    os.rename(out + ".part.mp4", out)
    return out

def scene(name, start, end, hold, speed, step, title, sub, phone=None):
    """Cut [start, end] of the lab video (sped up), hold the last frame, frame it, caption it."""
    end = end - 0.3  # the recording runs a little behind the step marks
    seg = max(end - start, 0.1)
    vid_dur = seg / speed
    total = vid_dur + hold
    lab = (f"[0:v]trim=start={start}:end={end},setpts=(PTS-STARTPTS)/{speed},fps={FPS},"
           f"tpad=stop_mode=clone:stop_duration={hold},scale=1280:900[lab]")
    inputs = ["-i", os.path.join(REC, "lab.webm")]
    canvas = f"color=c={BG}:s={W}x{H}:r={FPS}:d={total}[bg]"
    if phone:
        ps, pe = phone
        inputs += ["-i", os.path.join(REC, "phone.webm")]
        ph = (f"[1:v]trim=start={ps}:end={pe},setpts=(PTS-STARTPTS)/{speed},fps={FPS},"
              f"tpad=stop_mode=clone:stop_duration={hold},scale=390:844[ph]")
        layout = (f"{canvas};{lab};{ph};[bg][lab]overlay=110:150:shortest=1[a];"
                  f"[a][ph]overlay=1440:166:shortest=1[v0]")
    else:
        layout = f"{canvas};{lab};[bg][lab]overlay=(W-w)/2:150:shortest=1[v0]"
    graph = f"{layout};[v0]{caption(step, title, sub)},fade=t=in:st=0:d=0.25[v]"
    out = os.path.join(tmp, f"{name}.mp4")
    if FRAMES:
        run([*inputs, "-filter_complex", graph, "-map", "[v]", "-ss", str(max(total - 0.5, 0)), "-frames:v", "1",
             OUT.replace(".mp4", f"-{name}.png")])
        return None
    run([*inputs, "-filter_complex", graph, "-map", "[v]", "-t", str(total), *ENC, out + ".part.mp4"])
    os.rename(out + ".part.mp4", out)
    return out

S = lambda p: at(p, "start")
E = lambda p: at(p, "end")
end_all = max(m["t"] for m in marks) + 0.8
scenes = [
    card("00-title", ["Pocketdesk", "Your workspace, on any computer. Leaves nothing behind.",
                      "Recorded from the automated end-to-end test (GitHub and Claude are stand-ins here)"], 4.5),
    scene("01-qr", S("lab PC shows"), E("lab PC shows"), 3.0, 1, "1", "On a lab PC, sign in with a QR code",
          "No password typed on a shared computer"),
    scene("02-phone", S("phone approves"), E("phone approves"), 3.5, 0.6, "2", "Approve on your phone",
          "The lab PC gets a Lab-mode session: nothing is kept after sign-out",
          phone=(S("phone approves"), E("phone approves"))),
    scene("03-proposal", S("Claude proposes"), E("Claude proposes"), 4.5, 0.8, "3", "Paste a GitHub repo, Claude proposes the setup",
          "Packages, commands, ports. Nothing runs until you approve; risky commands are flagged"),
    scene("04-start", S("approve ->"), E("start:"), 3.0, 1.2, "4", "Approve: the image builds, setup runs",
          "In a locked-down container: read-only root, no capabilities, its own firewalled network"),
    scene("05-open", at("workspace ui", "shown") - 0.8, at("workspace ui", "shown") + 1.0, 3.0, 1, "5", "Open it in the browser",
          "Served from a separate origin, behind forward-auth (VS Code or a desktop in real templates)"),
    scene("06-tour", S("repo tour"), E("repo tour"), 3.5, 0.6, "6", "About: Claude explains the repo in five lines", ""),
    scene("07-stop", S("stop"), E("stop"), 1.5, 4, "7", "Stop: files stay in your encrypted home",
          "Claude writes a recap of the session (secrets are scrubbed first)"),
    scene("08-recap", S("recap appears"), E("recap appears"), 4.5, 0.6, "8", "Where you left off", ""),
    scene("09-burn", S("burn the workspace"), E("burn the workspace"), 2.5, 1.6, "9", "Burn: crypto-shredding",
          "The key is destroyed first; you get a signed wipe certificate"),
    scene("10-signout", S("Lab-mode sign-out"), end_all, 3.5, 1, "10", "Sign out: the browser is wiped",
          "Audit of a real Chrome profile afterwards: 0 leftovers"),
    card("99-end", ["Pocketdesk", "Bring your own AI over MCP  ·  encrypted homes  ·  free self-hosting",
                    "github.com/<you>/pocketdesk"], 4.5),
]
if FRAMES:
    print("frames written next to", OUT)
    sys.exit(0)
lst = os.path.join(tmp, "list.txt")
with open(lst, "w") as f:
    for s in scenes:
        f.write(f"file '{s}'\n")
run(["-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", OUT + ".part.mp4"])
os.rename(OUT + ".part.mp4", OUT)
print(OUT)
