import type { ContainerRuntime } from "./runtime.js";
import { HOME_DIR } from "./spec.js";

/**
 * File operations inside a running workspace, for the MCP tools. Everything runs as the workspace
 * user via one fixed script; the path and other values are passed as arguments (never spliced
 * into the script). Paths are resolved with `realpath -m` inside the container (so symlinks are
 * followed) and must land inside the home folder.
 */
export const FS_SCRIPT = String.raw`set -u
H="${HOME_DIR}"
op="$1"; rel="$2"
case "$rel" in
  "$H"|"$H"/*) p=$(realpath -m -- "$rel") ;;
  /*) echo "pd:escape" >&2; exit 64 ;;
  *) p=$(realpath -m -- "$H/$rel") ;;
esac
case "$p" in "$H"|"$H"/*) ;; *) echo "pd:escape" >&2; exit 64 ;; esac
case "$op" in
  read)
    [ -f "$p" ] || { echo "pd:notfound" >&2; exit 66; }
    stat -c %s -- "$p"
    head -c "$3" -- "$p" ;;
  list)
    [ -d "$p" ] || { echo "pd:notfound" >&2; exit 66; }
    cd -- "$p" && find . -mindepth 1 -maxdepth 1 -printf '%y\t%s\t%T@\t%P\0' 2>/dev/null | head -z -n "$3" ;;
  search)
    [ -d "$p" ] || { echo "pd:notfound" >&2; exit 66; }
    cd -- "$p" || exit 66
    if [ -n "${"$"}{5:-}" ]; then inc="--include=$5"; else inc="--include=*"; fi
    grep -rnI -m 5 -F --exclude-dir=.git --exclude-dir=node_modules --exclude-dir=.venv --exclude-dir=__pycache__ "$inc" -e "$3" -- . 2>/dev/null | head -n "$4"
    exit 0 ;;
  write)
    [ -d "$p" ] && { echo "pd:isdir" >&2; exit 66; }
    mkdir -p -- "$(dirname -- "$p")" && cat > "$p" && echo "$p" ;;
  *) echo "pd:badop" >&2; exit 2 ;;
esac`;

export class FsError extends Error {
  constructor(
    readonly code: "escape" | "not_found" | "is_dir" | "not_running" | "failed",
    message: string,
  ) {
    super(message);
  }
}

const rel = (p: string) =>
  p === HOME_DIR ? "." : p.startsWith(`${HOME_DIR}/`) ? p.slice(HOME_DIR.length + 1) : p;

export interface DirEntry {
  name: string;
  type: "file" | "dir" | "link" | "other";
  size: number;
  modified: string;
}

export class WorkspaceFiles {
  constructor(private readonly runtime: ContainerRuntime) {}

  private async run(id: string, args: string[], input?: Buffer, maxBytes = 1024 * 1024) {
    const r = await this.runtime.execCapture(id, ["/bin/sh", "-c", FS_SCRIPT, "pd-fs", ...args], {
      input,
      maxBytes,
      timeoutS: 20,
    });
    const err = r.stderr.toString();
    if (r.exitCode === 64 || err.includes("pd:escape"))
      throw new FsError("escape", "That path is outside the workspace's home folder");
    if (r.exitCode === 66 && err.includes("pd:isdir"))
      throw new FsError("is_dir", "That path is a folder");
    if (r.exitCode === 66) throw new FsError("not_found", "No such file or folder");
    if (r.timedOut) throw new FsError("failed", "Timed out");
    if (r.exitCode !== 0) throw new FsError("failed", `Failed (exit ${r.exitCode})`);
    return r;
  }

  async read(id: string, path: string, maxBytes = 256 * 1024) {
    const r = await this.run(id, ["read", path, String(maxBytes)], undefined, maxBytes + 64);
    const nl = r.stdout.indexOf(0x0a);
    const size = Number(r.stdout.subarray(0, nl).toString());
    const body = r.stdout.subarray(nl + 1);
    const binary = body.subarray(0, 8000).includes(0);
    return {
      path,
      size,
      truncated: size > body.length,
      binary,
      content: binary ? null : body.toString("utf8"),
    };
  }

  async list(
    id: string,
    path: string,
    limit = 500,
  ): Promise<{ path: string; entries: DirEntry[]; truncated: boolean }> {
    const r = await this.run(id, ["list", path || ".", String(limit + 1)]);
    const types: Record<string, DirEntry["type"]> = { f: "file", d: "dir", l: "link" };
    const entries = r.stdout
      .toString("utf8")
      .split("\0")
      .filter(Boolean)
      .map((rec) => {
        const [t, size, mtime, ...name] = rec.split("\t");
        return {
          name: name.join("\t"),
          type: types[t ?? ""] ?? "other",
          size: Number(size),
          modified: new Date(Number(mtime) * 1000).toISOString(),
        };
      })
      .sort(
        (a, b) =>
          (a.type === "dir" ? 0 : 1) - (b.type === "dir" ? 0 : 1) || a.name.localeCompare(b.name),
      );
    return {
      path: path || ".",
      entries: entries.slice(0, limit),
      truncated: entries.length > limit,
    };
  }

  async search(id: string, query: string, path = ".", glob = "", limit = 100) {
    const r = await this.run(id, ["search", path || ".", query, String(limit + 1), glob]);
    const matches = r.stdout
      .toString("utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const m = line.match(/^\.\/(.*?):(\d+):(.*)$/);
        return m ? { file: m[1]!, line: Number(m[2]), text: m[3]!.slice(0, 300) } : null;
      })
      .filter((m): m is { file: string; line: number; text: string } => m !== null);
    return {
      query,
      path: path || ".",
      matches: matches.slice(0, limit),
      truncated: matches.length > limit,
    };
  }

  async write(id: string, path: string, content: Buffer) {
    const r = await this.run(id, ["write", path], content);
    return { path: rel(r.stdout.toString().trim()), bytes: content.length };
  }
}

/** Run a shell command for an agent: cwd confined to home, as uid 1000, time- and output-capped. */
export const EXEC_SCRIPT = String.raw`H="${HOME_DIR}"
p=$(realpath -m -- "$H/$1")
case "$p" in "$H"|"$H"/*) ;; *) echo "pd:escape" >&2; exit 64 ;; esac
cd -- "$p" 2>/dev/null || { echo "pd:notfound" >&2; exit 66; }
[ -r /run/pocketdesk/env ] && . /run/pocketdesk/env
exec /bin/sh -c "$2"`;

/**
 * Snapshots live inside the home (~/.pocketdesk/snapshots), so they're encrypted with it and
 * destroyed by Burn. Big rebuildable folders are skipped.
 */
const SNAP_DIR = `${HOME_DIR}/.pocketdesk/snapshots`;
const SKIP = [".pocketdesk", "node_modules", ".venv", ".cache"];
export const SNAPSHOT_SCRIPT = String.raw`set -eu
H="${HOME_DIR}"; D="${SNAP_DIR}"
mkdir -p "$D"
case "$1" in
  create)
    tar -czf "$D/$2.tgz.part" ${SKIP.map((s) => `--exclude=./${s}`).join(" ")} -C "$H" . || [ $? -eq 1 ]
    mv "$D/$2.tgz.part" "$D/$2.tgz"
    ls -1t "$D" | grep '\.tgz$' | tail -n +$(( $3 + 1 )) | while read -r f; do rm -f -- "$D/$f"; done
    stat -c %s -- "$D/$2.tgz" ;;
  list)
    find "$D" -maxdepth 1 -name '*.tgz' -printf '%f\t%s\t%T@\n' ;;
  restore)
    [ -f "$D/$2.tgz" ] || { echo "pd:notfound" >&2; exit 66; }
    find "$H" -mindepth 1 -maxdepth 1 ${SKIP.map((s) => `! -name ${s}`).join(" ")} -exec rm -rf -- {} +
    tar -xzf "$D/$2.tgz" -C "$H" ;;
  *) exit 2 ;;
esac`;

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
}

export class WorkspaceShell {
  constructor(private readonly runtime: ContainerRuntime) {}

  async exec(
    id: string,
    command: string,
    cwd = ".",
    timeoutS = 60,
    maxBytes = 64 * 1024,
  ): Promise<ExecResult> {
    const r = await this.runtime.execCapture(
      id,
      ["/bin/sh", "-c", EXEC_SCRIPT, "pd-exec", cwd, command],
      {
        maxBytes,
        timeoutS,
      },
    );
    const stderr = r.stderr.toString("utf8");
    if (r.exitCode === 64 && stderr.includes("pd:escape"))
      throw new FsError("escape", "cwd is outside the home folder");
    if (r.exitCode === 66 && stderr.includes("pd:notfound"))
      throw new FsError("not_found", "cwd doesn't exist");
    return {
      exitCode: r.exitCode,
      stdout: r.stdout.toString("utf8"),
      stderr,
      truncated: r.truncated,
      timedOut: r.timedOut,
    };
  }

  private async snap(id: string, args: string[], timeoutS = 300) {
    const r = await this.runtime.execCapture(
      id,
      ["/bin/sh", "-c", SNAPSHOT_SCRIPT, "pd-snap", ...args],
      {
        maxBytes: 64 * 1024,
        timeoutS,
      },
    );
    if (r.exitCode === 66) throw new FsError("not_found", "No such snapshot");
    if (r.timedOut) throw new FsError("failed", "Snapshot timed out (home too big?)");
    if (r.exitCode !== 0)
      throw new FsError("failed", `Snapshot failed: ${r.stderr.toString().slice(-300)}`);
    return r.stdout.toString();
  }

  async snapshot(id: string, name: string, keep = 5) {
    const size = Number((await this.snap(id, ["create", name, String(keep)])).trim());
    return { name, bytes: size };
  }

  async snapshots(id: string) {
    return (await this.snap(id, ["list"], 30))
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const [file, size, mtime] = l.split("\t");
        return {
          name: file!.replace(/\.tgz$/, ""),
          bytes: Number(size),
          createdAt: new Date(Number(mtime) * 1000).toISOString(),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async restore(id: string, name: string) {
    await this.snap(id, ["restore", name]);
    return { restored: name };
  }
}
