import { describe, expect, it } from "vitest";
import type { Runner } from "./runner.js";
import { LuksScratchStore } from "./scratch-store.js";

function fakeHost() {
  const files = new Set<string>();
  const open = new Set<string>();
  const mounts = new Set<string>();
  const log: { cmd: string; args: string[]; stdin?: Buffer }[] = [];
  const run: Runner = async (cmd, args, o = {}) => {
    log.push({ cmd, args, stdin: o.input ? Buffer.from(o.input) : undefined });
    const ok = { code: 0, stdout: "", stderr: "" };
    const no = { code: 1, stdout: "", stderr: "" };
    if (cmd === "test") return files.has(args[1]!) ? ok : no;
    if (cmd === "truncate") files.add(args[2]!);
    if (cmd === "rm") files.delete(args.at(-1)!);
    if (cmd === "mountpoint") return mounts.has(args[1]!) ? ok : no;
    if (cmd === "mount") mounts.add(args.at(-1)!);
    if (cmd === "umount") mounts.delete(args[0]!);
    if (cmd === "blkid") return { code: 2, stdout: "", stderr: "" };
    if (cmd === "cryptsetup" && args[0] === "status")
      return open.has(args[1]!) ? ok : { code: 4, stdout: "", stderr: "" };
    if (cmd === "cryptsetup" && args[0] === "open") open.add(args.at(-1)!);
    if (cmd === "cryptsetup" && args[0] === "close") open.delete(args[1]!);
    return ok;
  };
  return { run, files, open, mounts, log };
}

describe("LuksScratchStore", () => {
  it("creates an encrypted scratch volume with a random throwaway key", async () => {
    const h = fakeHost();
    const store = new LuksScratchStore(h.run, "/d");
    expect(await store.create("my-app", 20)).toBe("/d/scratch-mnt/my-app");
    const keyed = h.log.filter((c) => c.stdin);
    expect(keyed.map((c) => c.args[0])).toEqual(["luksFormat", "open"]);
    expect(keyed[0]!.stdin!.length).toBe(32);
    expect(keyed[0]!.stdin!.equals(Buffer.alloc(32))).toBe(false);
    expect(h.log.find((c) => c.args[0] === "luksFormat")!.args).toContain("pbkdf2");
  });

  it("uses a different key every session", async () => {
    const h = fakeHost();
    const store = new LuksScratchStore(h.run, "/d");
    await store.create("my-app", 1);
    await store.create("my-app", 1);
    const formats = h.log
      .filter((c) => c.args[0] === "luksFormat")
      .map((c) => c.stdin!.toString("hex"));
    expect(formats).toHaveLength(2);
    expect(formats[0]).not.toBe(formats[1]);
  });

  it("destroy unmounts, locks, erases key slots and deletes the file", async () => {
    const h = fakeHost();
    const store = new LuksScratchStore(h.run, "/d");
    await store.create("my-app", 1);
    await store.destroy("my-app");
    expect(h.mounts.size + h.open.size + h.files.size).toBe(0);
    const order = h.log
      .map((c) => `${c.cmd}:${c.args[0]}`)
      .filter((x) => /umount|close|luksErase|rm:/.test(x));
    expect(order.slice(-4)).toEqual([
      "umount:/d/scratch-mnt/my-app",
      "cryptsetup:close",
      "cryptsetup:luksErase",
      "rm:-f",
    ]);
    await store.destroy("my-app"); // idempotent
  });

  it("never reuses a leftover volume from a crash", async () => {
    const h = fakeHost();
    h.files.add("/d/scratch/my-app.luks");
    await new LuksScratchStore(h.run, "/d").create("my-app", 1);
    const ops = h.log.map((c) => c.args[0]);
    expect(ops.indexOf("luksErase")).toBeLessThan(ops.indexOf("luksFormat"));
  });

  it("rejects unsafe workspace ids", () => {
    const store = new LuksScratchStore(fakeHost().run);
    for (const bad of ["../x", "A", "a/b", ""]) expect(() => store.paths(bad)).toThrow();
  });
});
