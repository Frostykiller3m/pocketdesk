import { describe, expect, it } from "vitest";
import { ResticBackupStore } from "./backup-store.js";
import { LuksHomeStore } from "./home-store.js";
import type { Runner } from "./runner.js";

const PASS = Buffer.from("backup-password-0123456789");

function fakeRestic() {
  const repos = new Map<string, string[]>();
  const files = new Set<string>();
  const log: { cmd: string; args: string[]; stdin?: string }[] = [];
  const run: Runner = async (cmd, args, o = {}) => {
    log.push({ cmd, args, stdin: o.input?.toString() });
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (cmd === "test") return files.has(args[1]!) ? ok() : { code: 1, stdout: "", stderr: "" };
    if (cmd !== "restic") return ok();
    const repo = args[1]!;
    const sub = args[args.indexOf("--quiet") + 1];
    if (sub === "cat") return repos.has(repo) ? ok() : { code: 10, stdout: "", stderr: "" };
    if (sub === "init") repos.set(repo, []);
    if (sub === "backup") repos.get(repo)!.push(`snap${repos.get(repo)!.length}`);
    if (sub === "snapshots") return ok(JSON.stringify(repos.get(repo)!.map((id) => ({ id }))));
    if (sub === "forget") {
      const ids = args.slice(args.indexOf("--prune") + 1);
      const keepIdx = args.indexOf("--keep-last");
      if (keepIdx >= 0) repos.set(repo, repos.get(repo)!.slice(-Number(args[keepIdx + 1])));
      else
        repos.set(
          repo,
          repos.get(repo)!.filter((s) => !ids.includes(s)),
        );
    }
    if (sub === "restore") files.add(args[args.indexOf("--include") + 1]!);
    return ok();
  };
  return { run, repos, files, log };
}

describe("ResticBackupStore", () => {
  it("initialises a per-owner repo, backs up, keeps the last 3, password only on stdin", async () => {
    const h = fakeRestic();
    h.files.add("/d/homes/u1.luks");
    const store = new ResticBackupStore(h.run, "s3:https://s3.example/bucket/", PASS);
    for (let i = 0; i < 5; i++) await store.backup("u1", "/d/homes/u1.luks");
    expect(store.repo("u1")).toBe("s3:https://s3.example/bucket/homes/u1");
    expect(h.repos.get(store.repo("u1"))).toHaveLength(3);
    for (const c of h.log.filter((c) => c.cmd === "restic")) {
      expect(c.args.join(" ")).not.toContain(PASS.toString());
      expect(c.args).toEqual(expect.arrayContaining(["--password-command", "cat"]));
      expect(c.stdin).toBe(PASS.toString());
    }
  });

  it("restores only when there is a snapshot, and purges everything", async () => {
    const h = fakeRestic();
    const store = new ResticBackupStore(h.run, "/backups", PASS);
    expect(await store.restore("u1", "/d/homes/u1.luks")).toBe(false);
    h.files.add("/d/homes/u1.luks");
    await store.backup("u1", "/d/homes/u1.luks");
    h.files.clear();
    expect(await store.restore("u1", "/d/homes/u1.luks")).toBe(true);
    expect(h.files.has("/d/homes/u1.luks")).toBe(true);
    expect(await store.purge("u1")).toBe(1);
    expect(h.repos.get(store.repo("u1"))).toEqual([]);
    expect(await store.purge("nobody")).toBe(0);
  });

  it("rejects a weak password and unsafe owners", () => {
    expect(() => new ResticBackupStore(fakeRestic().run, "/b", Buffer.from("short"))).toThrow();
    expect(() => new ResticBackupStore(fakeRestic().run, "/b", PASS).repo("../x")).toThrow();
  });
});

describe("LuksHomeStore with backups", () => {
  it("backs up after locking, restores a missing home before opening, purges on burn", async () => {
    const events: string[] = [];
    const backups = {
      backup: async (o: string) => void events.push(`backup:${o}`),
      restore: async (o: string) => (events.push(`restore:${o}`), false),
      purge: async (o: string) => (events.push(`purge:${o}`), 2),
    };
    const run: Runner = async (cmd, args) => {
      if (cmd === "cryptsetup" && args[0] === "luksDump")
        return { code: 0, stdout: "Keyslots:\n  0: luks2\nTokens:\n", stderr: "" };
      if (cmd === "stat") return { code: 0, stdout: "1048576\n", stderr: "" };
      if (
        ["test", "mountpoint", "blkid"].includes(cmd) ||
        (cmd === "cryptsetup" && args[0] === "status")
      ) {
        events.push(`${cmd}:${args[0]}`);
        return { code: 1, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const store = new LuksHomeStore(run, "/d", { backups });
    await store.acquire("u1", Buffer.alloc(32, 1), 1);
    await store.release("u1");
    const report = await store.burn("u1", 0);
    const mine = events.filter((e) => /^(backup|restore|purge)/.test(e));
    expect(mine).toEqual(["restore:u1", "backup:u1", "purge:u1"]);
    expect(report.backupSnapshotsDeleted).toBe(2);
  });
});
