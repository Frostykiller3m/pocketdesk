import { z } from "zod";
import { ServiceError } from "../workspaces/service";

/**
 * Reads just enough of a GitHub repo for Claude to propose an environment: README, manifests,
 * Dockerfile, devcontainer, and lockfile NAMES (never their huge contents). Everything returned
 * is untrusted text from the internet; callers must treat it as data, never as instructions.
 */
export const MAX_TOTAL_BYTES = 60 * 1024;
export const MAX_FILE_BYTES = 20 * 1024;

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const REF = /^[A-Za-z0-9_./-]{1,200}$/;

export interface RepoRef {
  owner: string;
  repo: string;
  ref?: string;
}

export function parseRepoUrl(input: string): RepoRef {
  let url: URL;
  try {
    url = new URL(input.trim().replace(/^(?!https?:\/\/)/, "https://"));
  } catch {
    throw new ServiceError("invalid", "That doesn't look like a GitHub URL");
  }
  if (url.hostname !== "github.com" && url.hostname !== "www.github.com") {
    throw new ServiceError("invalid", "Only github.com repositories are supported");
  }
  const parts = url.pathname.split("/").filter(Boolean);
  const [owner, rawRepo, kind, ...rest] = parts;
  const repo = rawRepo?.replace(/\.git$/, "");
  if (!owner || !repo || !NAME.test(owner) || !NAME.test(repo) || repo === "." || repo === "..") {
    throw new ServiceError("invalid", "Use a URL like https://github.com/owner/repo");
  }
  let ref: string | undefined;
  if (kind === "tree" && rest.length > 0) {
    ref = rest.join("/");
    if (!REF.test(ref) || ref.includes(".."))
      throw new ServiceError("invalid", "Unsupported branch or tag name");
  }
  return { owner, repo, ref };
}

/** Files we read (in priority order), matched against paths from the repo root. */
const WANTED: RegExp[] = [
  /^readme(\.(md|rst|txt))?$/i,
  /^\.devcontainer\/devcontainer\.json$/,
  /^\.devcontainer\/Dockerfile$/,
  /^Dockerfile$/,
  /^package\.json$/,
  /^pyproject\.toml$/,
  /^requirements[\w.-]*\.txt$/,
  /^environment\.ya?ml$/,
  /^Cargo\.toml$/,
  /^go\.mod$/,
  /^\.nvmrc$/,
  /^\.python-version$/,
  /^Makefile$/,
];
const LOCKFILES =
  /^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|poetry\.lock|uv\.lock|Pipfile\.lock|Cargo\.lock|go\.sum)$/;

export interface RepoSnapshot {
  owner: string;
  repo: string;
  ref: string;
  sha: string;
  topLevel: string[];
  lockfiles: string[];
  files: { path: string; content: string; truncated: boolean }[];
  skipped: { path: string; reason: string }[];
  treeTruncated: boolean;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const RepoInfo = z.object({ default_branch: z.string(), private: z.boolean().optional() });
const Commit = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) });
const Tree = z.object({
  truncated: z.boolean().optional(),
  tree: z.array(z.object({ path: z.string(), type: z.string(), size: z.number().optional() })),
});

export async function readRepo(
  input: string,
  opts: { token?: string; fetch?: Fetch; api?: string } = {},
): Promise<RepoSnapshot> {
  const { owner, repo, ref: wantedRef } = parseRepoUrl(input);
  const doFetch = opts.fetch ?? fetch;
  // GITHUB_API_URL: GitHub Enterprise, or a local fake in end-to-end tests.
  const api = opts.api ?? process.env.GITHUB_API_URL ?? "https://api.github.com";
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "pocketdesk",
    ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
  };
  const get = async (path: string, accept?: string): Promise<Response> => {
    const res = await doFetch(`${api}${path}`, {
      headers: accept ? { ...headers, Accept: accept } : headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) {
      throw new ServiceError(
        "not_found",
        opts.token
          ? "Repository or branch not found"
          : "Repository not found (private repos need a GITHUB_TOKEN secret)",
      );
    }
    if (res.status === 403 || res.status === 429) {
      throw new ServiceError(
        "conflict",
        "GitHub rate limit reached; add a GITHUB_TOKEN secret or try later",
      );
    }
    if (!res.ok) throw new ServiceError("worker_failed", `GitHub returned ${res.status}`);
    return res;
  };
  const base = `/repos/${owner}/${repo}`;

  const info = RepoInfo.parse(await (await get(base)).json());
  const ref = wantedRef ?? info.default_branch;
  const { sha } = Commit.parse(
    await (await get(`${base}/commits/${encodeURIComponent(ref)}`)).json(),
  );
  const tree = Tree.parse(await (await get(`${base}/git/trees/${sha}?recursive=1`)).json());

  const blobs = tree.tree.filter((t) => t.type === "blob");
  const topLevel = tree.tree
    .filter((t) => !t.path.includes("/"))
    .map((t) => (t.type === "tree" ? `${t.path}/` : t.path))
    .sort();
  const lockfiles = blobs.filter((b) => LOCKFILES.test(b.path)).map((b) => b.path);

  const candidates = WANTED.flatMap((re) => blobs.filter((b) => re.test(b.path)));
  const files: RepoSnapshot["files"] = [];
  const skipped: RepoSnapshot["skipped"] = [];
  let total = 0;
  for (const c of candidates) {
    if (files.some((f) => f.path === c.path)) continue;
    if (total >= MAX_TOTAL_BYTES) {
      skipped.push({ path: c.path, reason: "total size limit reached" });
      continue;
    }
    const raw = await (
      await get(
        `${base}/contents/${c.path.split("/").map(encodeURIComponent).join("/")}?ref=${sha}`,
        "application/vnd.github.raw+json",
      )
    ).text();
    const budget = Math.min(MAX_FILE_BYTES, MAX_TOTAL_BYTES - total);
    const bytes = Buffer.from(raw);
    const truncated = bytes.length > budget;
    const content = truncated ? bytes.subarray(0, budget).toString("utf8").replace(/�+$/, "") : raw;
    if (raw.includes("\u0000")) {
      skipped.push({ path: c.path, reason: "binary file" });
      continue;
    }
    total += Buffer.byteLength(content);
    files.push({ path: c.path, content, truncated });
  }
  return {
    owner,
    repo,
    ref,
    sha,
    topLevel,
    lockfiles,
    files,
    skipped,
    treeTruncated: Boolean(tree.truncated),
  };
}
