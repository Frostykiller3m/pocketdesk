import { createHash } from "node:crypto";

/** apt package names as allowed by EnvironmentConfig (re-checked here: the worker trusts nobody). */
export const APT_NAME = /^[a-z0-9][a-z0-9+.-]{0,62}$/;

export function buildTag(prefix: string, template: string, packages: string[]): string {
  const sorted = [...new Set(packages)].sort();
  const hash = createHash("sha256")
    .update(`${template}\n${sorted.join("\n")}`)
    .digest("hex")
    .slice(0, 16);
  return `${prefix}-build/${template}:${hash}`;
}

/** Dockerfile adding system packages to a template image; ends as the workspace user again. */
export function buildDockerfile(baseImage: string, packages: string[]): string {
  const pkgs = [...new Set(packages)].sort();
  for (const p of pkgs) if (!APT_NAME.test(p)) throw new Error(`invalid package name`);
  return [
    `FROM ${baseImage}`,
    "USER 0:0", // numeric: works even in images without /etc/passwd
    `RUN apt-get update && apt-get install -y --no-install-recommends ${pkgs.join(" ")} && rm -rf /var/lib/apt/lists/*`,
    "USER 1000:1000",
    "",
  ].join("\n");
}

export interface SetupRequest {
  repoUrl: string;
  sha: string;
  dir: string;
  commands: string[];
}

const REPO_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIR = /^[A-Za-z0-9_.-]{1,100}$/;

/**
 * Shell script run as the workspace user (fed on stdin to `sh -s`): clone once at the approved
 * commit, then run the approved setup commands in order, echoing each. Values are validated and
 * the only free-form strings (the commands) are exactly what the user approved.
 */
export function setupScript(req: SetupRequest): string {
  if (
    !REPO_URL.test(req.repoUrl) ||
    !SHA.test(req.sha) ||
    !DIR.test(req.dir) ||
    req.dir.startsWith(".")
  ) {
    throw new Error("invalid setup request");
  }
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const lines = [
    "set -e",
    'cd "$HOME"',
    `if [ ! -d ${quote(req.dir)}/.git ]; then echo "$ git clone ${req.repoUrl}"; git clone --quiet ${quote(req.repoUrl)} ${quote(req.dir)}; fi`,
    `cd ${quote(req.dir)}`,
    `git -c advice.detachedHead=false checkout --quiet ${req.sha}`,
    `echo "$ checked out ${req.sha.slice(0, 12)}"`,
  ];
  for (const c of req.commands) {
    lines.push(`echo ${quote(`$ ${c}`)}`);
    lines.push(c);
  }
  lines.push('echo "$ setup finished"');
  return `${lines.join("\n")}\n`;
}
