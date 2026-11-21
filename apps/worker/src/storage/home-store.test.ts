import { describe, expect, it } from "vitest";
import { LuksHomeStore, safeOwner } from "./home-store.js";
import type { Runner } from "./runner.js";

const KEY = Buffer.alloc(32, 7);

/** Fake host: tracks files, open LUKS mappings, filesystems and mounts. */
function fakeHost(opts: { failMount?: boolean } = {}) {
  const files = new Set<string>();
  const open = new Set<string>();
  const fs = new Set<string>();
  const mounts = new Set<string>();
  const log: { cmd: string; args: string[]; stdin?: string }[] = [];
  const run: Runner = async (cmd, args, o = {}) => {
    log.push({ cmd, args, stdin: o.input?.toString("hex") });
    const ok = { code: 0, stdout: "", stderr: "" };
    const no = { code: 1, stdout: "", stderr: "" };
    switch (cmd) {
      case "test":
        return files.has(args[1]!) ? ok : no;
      case "truncate":
        files.add(args[2]!);
        return ok;
      case "mountpoint":
        return mounts.has(args[1]!) ? ok : no;
      case "blkid":
        return fs.has(args.at(-1)!) ? ok : { code: 2, stdout: "", stderr: "" };
      case "mkfs.ext4":
        fs.add(args.at(-1)!);
        return ok;
      case "mount":
        if (opts.failMount) return { code: 32, stdout: "", stderr: "mount failed" };
        mounts.add(args.at(-1)!);
        return ok;
      case "umount":
        mounts.delete(args[0]!);
        return ok;
      case "stat":
        return { code: 0, stdout: `${3 * 1024 * 1024 * 1024}\n`, stderr: "" };
      case "rm":
        files.delete(args.at(-1)!);
        return ok;
      case "cryptsetup": {
        const [sub] = args;
        if (sub === "luksDump") {
          return {
            code: 0,
            stderr: "",
            stdout:
              "LUKS header information\nVersion: 2\nKeyslots:\n  0: luks2\n\tKey: 512 bits\nTokens:\nDigests:\n  0: pbkdf2\n",
          };
        }
        if (sub === "status") return open.has(args[1]!) ? ok : { code: 4, stdout: "", stderr: "" };
        if (sub === "open") open.add(args.at(-1)!);
        if (sub === "close") open.delete(args[1]!);
        return ok;
      }
      default:
        return ok;
    }
  };
  return { run, files, open, fs, mounts, log };
}

describe("LuksHomeStore", () => {
  it("creates, formats, unlocks and mounts a new home, passing the key on stdin only", async () => {
    const h = fakeHost();
    const store = new LuksHomeStore(h.run, "/var/lib/pocketdesk");
    const mount = await store.acquire("user-1", KEY, 10);
    expect(mount).toEqual({ kind: "bind", path: "/var/lib/pocketdesk/mnt/user-1" });

    const seq = h.log.map((c) => `${c.cmd} ${c.args[0] ?? ""}`);
    expect(seq).toEqual(
      expect.arrayContaining([
        "truncate -s",
        "cryptsetup luksFormat",
        "cryptsetup open",
        "mkfs.ext4 -q",
        "mount -o",
      ]),
    );
    const format = h.log.find((c) => c.args[0] === "luksFormat")!;
    expect(format.args).toEqual(
      expect.arrayContaining(["--type", "luks2", "--pbkdf", "argon2id", "--key-file", "-"]),
    );
    for (const c of h.log) {
      expect(c.args.join(" ")).not.toContain(KEY.toString("hex"));
      expect(c.args.join(" ")).not.toContain(KEY.toString("base64"));
    }
    expect(h.log.filter((c) => c.stdin).map((c) => c.args[0])).toEqual(["luksFormat", "open"]);
    expect(h.log.find((c) => c.cmd === "mount")!.args).toContain("nodev,nosuid");
    expect(h.log.find((c) => c.cmd === "mkfs.ext4")!.args.join(" ")).toContain(
      "root_owner=1000:1000",
    );
  });

  it("never reformats an existing home", async () => {
    const h = fakeHost();
    const store = new LuksHomeStore(h.run);
    await store.acquire("user-1", KEY, 10);
    await store.release("user-1");
    h.log.length = 0;
    await store.acquire("user-1", KEY, 10);
    expect(h.log.map((c) => c.args[0])).not.toContain("luksFormat");
    expect(h.log.map((c) => c.cmd)).not.toContain("mkfs.ext4");
  });

  it("release unmounts and locks; nothing stays unlocked", async () => {
    const h = fakeHost();
    const store = new LuksHomeStore(h.run);
    await store.acquire("user-1", KEY, 10);
    expect(h.open.size).toBe(1);
    await store.release("user-1");
    expect(h.mounts.size).toBe(0);
    expect(h.open.size).toBe(0);
    await store.release("user-1"); // idempotent
  });

  it("re-locks the volume if mounting fails", async () => {
    const h = fakeHost({ failMount: true });
    const store = new LuksHomeStore(h.run);
    await expect(store.acquire("user-1", KEY, 10)).rejects.toThrow("mount failed");
    expect(h.open.size).toBe(0);
  });

  it("refuses missing or short keys and unsafe owner ids", async () => {
    const store = new LuksHomeStore(fakeHost().run);
    await expect(store.acquire("user-1", undefined, 10)).rejects.toThrow("home key required");
    await expect(store.acquire("user-1", Buffer.alloc(8), 10)).rejects.toThrow("home key required");
    for (const bad of ["../root", "a/b", "", "x".repeat(65), "user 1"]) {
      expect(() => safeOwner(bad)).toThrow();
    }
  });

  it("keeps different users' homes apart", () => {
    const store = new LuksHomeStore(fakeHost().run, "/d");
    expect(store.paths("alice")).toEqual({
      image: "/d/homes/alice.luks",
      mapper: "pdhome-alice",
      device: "/dev/mapper/pdhome-alice",
      mount: "/d/mnt/alice",
    });
    expect(store.paths("bob").image).not.toBe(store.paths("alice").image);
  });
});

describe("LuksHomeStore.burn", () => {
  it("locks, erases key slots, overwrites the header, then deletes", async () => {
    const h = fakeHost();
    const store = new LuksHomeStore(h.run, "/d");
    await store.acquire("user-1", KEY, 3);
    const report = await store.burn("user-1", 0);
    expect(report).toMatchObject({
      storage: "luks",
      existed: true,
      keySlotsErased: 1,
      headerBytesOverwritten: 16 * 1024 * 1024,
      fullPasses: 0,
      deleted: true,
    });
    const seq = h.log.map((c) => `${c.cmd}:${c.args[0]}`);
    const order = [
      "umount:/d/mnt/user-1",
      "cryptsetup:close",
      "cryptsetup:luksErase",
      "dd:if=/dev/urandom",
      "rm:-f",
    ].map((x) => seq.indexOf(x));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(h.files.size + h.open.size + h.mounts.size).toBe(0);
  });

  it("runs the requested full passes over the whole file (max 3)", async () => {
    const h = fakeHost();
    const store = new LuksHomeStore(h.run, "/d");
    await store.acquire("user-1", KEY, 3);
    const report = await store.burn("user-1", 9);
    expect(report.fullPasses).toBe(3);
    const full = h.log.filter((c) => c.cmd === "dd" && c.args.includes("count=3072"));
    expect(full).toHaveLength(3);
    expect(report.bytesOverwritten).toBe(3 * 3 * 1024 ** 3 + 16 * 1024 ** 2);
  });

  it("is safe when there is nothing to burn", async () => {
    const report = await new LuksHomeStore(fakeHost().run, "/d").burn("nobody", 1);
    expect(report).toMatchObject({ existed: false, deleted: false, keySlotsErased: 0 });
  });
});
