import { describe, expect, it } from "vitest";
import { MAX_FILE_BYTES, MAX_TOTAL_BYTES, parseRepoUrl, readRepo } from "./read-repo";

const SHA = "a".repeat(40);

/** Fake GitHub API for one repo: files = path -> content. */
function fakeGitHub(
  files: Record<string, string>,
  opts: { status?: number; truncated?: boolean } = {},
) {
  const calls: { url: string; auth?: string }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const h = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, auth: h.Authorization });
    if (opts.status) return new Response("{}", { status: opts.status });
    const u = new URL(url);
    const p = u.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, "");
    if (p === "") return Response.json({ default_branch: "main" });
    if (p.startsWith("/commits/")) return Response.json({ sha: SHA });
    if (p.startsWith("/git/trees/")) {
      const dirs = new Set(
        Object.keys(files)
          .filter((f) => f.includes("/"))
          .map((f) => f.split("/")[0]!),
      );
      return Response.json({
        truncated: opts.truncated ?? false,
        tree: [
          ...[...dirs].map((d) => ({ path: d, type: "tree" })),
          ...Object.keys(files).map((path) => ({ path, type: "blob", size: files[path]!.length })),
        ],
      });
    }
    if (p.startsWith("/contents/")) {
      const path = decodeURIComponent(p.slice("/contents/".length));
      return files[path] === undefined
        ? new Response("", { status: 404 })
        : new Response(files[path]);
    }
    return new Response("", { status: 404 });
  };
  return { fetch, calls };
}

describe("parseRepoUrl", () => {
  it("accepts the usual forms", () => {
    expect(parseRepoUrl("https://github.com/psf/requests")).toEqual({
      owner: "psf",
      repo: "requests",
      ref: undefined,
    });
    expect(parseRepoUrl("github.com/vercel/next.js.git")).toEqual({
      owner: "vercel",
      repo: "next.js",
      ref: undefined,
    });
    expect(parseRepoUrl("https://github.com/rust-lang/rustlings/tree/release/6.0")).toEqual({
      owner: "rust-lang",
      repo: "rustlings",
      ref: "release/6.0",
    });
  });
  it("dot segments are resolved by the URL parser before we see them (no escape possible)", () => {
    expect(parseRepoUrl("https://github.com/a/b/tree/../x")).toEqual({
      owner: "a",
      repo: "b",
      ref: undefined,
    });
  });
  it("rejects everything else", () => {
    for (const bad of [
      "",
      "not a url",
      "https://gitlab.com/a/b",
      "https://github.com/onlyowner",
      "https://github.com/a/..",
      "https://evil.com/github.com/a/b",
      "https://github.com/a b/c",
    ]) {
      expect(() => parseRepoUrl(bad)).toThrow();
    }
  });
});

describe("readRepo", () => {
  it("python repo: README, pyproject, requirements; lockfile names only", async () => {
    const gh = fakeGitHub({
      "README.md": "# Stats tools\nRun `python -m stats`",
      "pyproject.toml": "[project]\nname='stats'\nrequires-python='>=3.11'",
      "requirements.txt": "pandas\nnumpy",
      "poetry.lock": "x".repeat(100_000),
      "src/stats/__init__.py": "print('hi')",
    });
    const snap = await readRepo("https://github.com/me/stats", { fetch: gh.fetch });
    expect(snap).toMatchObject({
      owner: "me",
      repo: "stats",
      ref: "main",
      sha: SHA,
      lockfiles: ["poetry.lock"],
    });
    expect(snap.files.map((f) => f.path)).toEqual([
      "README.md",
      "pyproject.toml",
      "requirements.txt",
    ]);
    expect(snap.topLevel).toEqual([
      "README.md",
      "poetry.lock",
      "pyproject.toml",
      "requirements.txt",
      "src/",
    ]);
    expect(JSON.stringify(snap)).not.toContain("x".repeat(1000));
    expect(gh.calls.some((c) => c.url.includes("poetry.lock"))).toBe(false);
  });

  it("node repo with a devcontainer: devcontainer comes first after README", async () => {
    const gh = fakeGitHub({
      "package.json": '{"name":"app","scripts":{"dev":"vite"}}',
      "pnpm-lock.yaml": "lock",
      ".devcontainer/devcontainer.json": '{"image":"node:20"}',
      "README.md": "app",
      ".nvmrc": "20",
    });
    const snap = await readRepo("https://github.com/me/app", { fetch: gh.fetch });
    expect(snap.files.map((f) => f.path)).toEqual([
      "README.md",
      ".devcontainer/devcontainer.json",
      "package.json",
      ".nvmrc",
    ]);
    expect(snap.lockfiles).toEqual(["pnpm-lock.yaml"]);
  });

  it("rust repo on a branch, with a token for private repos", async () => {
    const gh = fakeGitHub({
      "Cargo.toml": "[package]\nname='x'",
      "Cargo.lock": "",
      Dockerfile: "FROM rust:1",
    });
    const snap = await readRepo("https://github.com/me/x/tree/dev", {
      fetch: gh.fetch,
      token: "ghp_test",
    });
    expect(snap.ref).toBe("dev");
    expect(snap.files.map((f) => f.path)).toEqual(["Dockerfile", "Cargo.toml"]);
    expect(gh.calls.every((c) => c.auth === "Bearer ghp_test")).toBe(true);
    expect(gh.calls.some((c) => c.url.includes("/commits/dev"))).toBe(true);
  });

  it("caps each file and the total, and says what it skipped", async () => {
    const big = "y".repeat(MAX_FILE_BYTES * 2);
    const gh = fakeGitHub({
      "README.md": big,
      "package.json": big,
      "pyproject.toml": big,
      "requirements.txt": big,
      Makefile: "all:",
    });
    const snap = await readRepo("https://github.com/me/big", { fetch: gh.fetch });
    const total = snap.files.reduce((n, f) => n + Buffer.byteLength(f.content), 0);
    expect(total).toBeLessThanOrEqual(MAX_TOTAL_BYTES);
    expect(snap.files.every((f) => Buffer.byteLength(f.content) <= MAX_FILE_BYTES)).toBe(true);
    expect(snap.files[0]!.truncated).toBe(true);
    expect(snap.skipped.length).toBeGreaterThan(0);
    expect(snap.skipped[0]!.reason).toMatch(/limit/);
  });

  it("explains missing repos and rate limits", async () => {
    await expect(
      readRepo("https://github.com/me/nope", { fetch: fakeGitHub({}, { status: 404 }).fetch }),
    ).rejects.toMatchObject({
      code: "not_found",
      message: expect.stringContaining("GITHUB_TOKEN"),
    });
    await expect(
      readRepo("https://github.com/me/x", { fetch: fakeGitHub({}, { status: 403 }).fetch }),
    ).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("skips binary files and reports a truncated tree", async () => {
    const gh = fakeGitHub({ "README.md": "a\u0000b" }, { truncated: true });
    const snap = await readRepo("https://github.com/me/bin", { fetch: gh.fetch });
    expect(snap.files).toEqual([]);
    expect(snap.skipped).toEqual([{ path: "README.md", reason: "binary file" }]);
    expect(snap.treeTruncated).toBe(true);
  });
});
