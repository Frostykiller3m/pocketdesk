/**
 * Collector run inside a workspace (as its user, fed to `sh -s`) just before it stops. Read-only:
 * shell history, git state of repos in ~, recently changed files, running processes. Every tool
 * is optional (`command -v`), output is capped by the caller.
 */
export const COLLECT_MAX_BYTES = 20 * 1024;

export const COLLECT_SCRIPT = `
cd "$HOME" 2>/dev/null || exit 0
# head/tail may be missing in minimal images: fall back to printing everything (capped by the worker)
t() { if command -v tail >/dev/null 2>&1; then tail -n "$1"; else cat; fi; }
h() { if command -v head >/dev/null 2>&1; then head -n "$1"; else cat; fi; }
echo "## shell history (last 200)"
for f in .bash_history .zsh_history .local/share/fish/fish_history; do [ -f "$f" ] && t 200 < "$f"; done
echo "## git"
for d in "$HOME"/*/ "$HOME"/*/*/; do
  [ -d "$d.git" ] || continue
  if command -v git >/dev/null 2>&1; then
    echo "### $(basename "$d")"
    git -C "$d" log -3 --format='%h %s (%cr)' 2>/dev/null
    git -C "$d" status --short 2>/dev/null | h 40
    git -C "$d" diff --stat 2>/dev/null | t 15
  fi
done
echo "## recently changed files (8 h)"
if command -v find >/dev/null 2>&1; then
  find "$HOME" -maxdepth 4 -type f -mmin -480 -not -path '*/.*' -not -path '*/node_modules/*' -not -path '*/.venv/*' 2>/dev/null | sed "s|$HOME/||" | h 40
fi
echo "## running"
if command -v ps >/dev/null 2>&1; then ps -eo etime,args 2>/dev/null | grep -v -e ' ps -eo' -e 'sh -s' | h 25; fi
`;

export function capOutput(lines: string[], maxBytes = COLLECT_MAX_BYTES): string {
  let out = "";
  for (const l of lines) {
    if (Buffer.byteLength(out) + Buffer.byteLength(l) + 1 > maxBytes) break;
    out += `${l}\n`;
  }
  return out;
}
