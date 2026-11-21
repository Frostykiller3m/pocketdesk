/**
 * Real cryptsetup test. Runs with LUKS_TESTS=1 on Linux with passwordless sudo.
 * Part 1 (any host with cryptsetup): real LUKS2 format, only the right key unlocks it.
 * Part 2 (hosts with device-mapper, e.g. CI): open, mount, write, lock, check the raw file has no
 * plaintext, reopen, read back; wrong key can't open.
 *   LUKS_TESTS=1 pnpm vitest run apps/worker/src/storage
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LuksHomeStore } from "./home-store.js";
import { makeRunner } from "./runner.js";

const enabled = process.env.LUKS_TESTS === "1";
const hasDm = (() => {
  try {
    return readFileSync("/proc/devices", "utf8").includes("device-mapper");
  } catch {
    return false;
  }
})();

describe.skipIf(!enabled)("LuksHomeStore (real cryptsetup)", () => {
  const run = makeRunner({ sudo: true });
  const owner = `itest-${Date.now().toString(36)}`;
  const key = randomBytes(32);
  const wrongKey = randomBytes(32);
  const marker = `POCKETDESK-PLAINTEXT-${randomBytes(8).toString("hex")}`;
  let dir = "";
  let store: LuksHomeStore;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "pd-luks-"));
    // Low argon2 memory keeps the test fast; production uses cryptsetup's defaults.
    store = new LuksHomeStore(run, dir, { pbkdfMemoryKb: 32 * 1024 });
  });

  afterAll(async () => {
    await store.close(owner).catch(() => undefined);
    await run("rm", ["-rf", dir]);
  });

  const testKey = async (k: Buffer) =>
    (
      await run(
        "cryptsetup",
        ["open", "--test-passphrase", "--key-file", "-", store.paths(owner).image],
        { input: k },
      )
    ).code;

  it("formats a real LUKS2 container with argon2id that only the right key unlocks", async () => {
    await store.acquire(owner, Buffer.from(key), 1).catch((err: Error) => {
      if (hasDm) throw err; // without device-mapper only the open step can fail
    });
    const image = store.paths(owner).image;
    expect((await run("cryptsetup", ["isLuks", image])).code).toBe(0);
    const dump = (await run("cryptsetup", ["luksDump", image])).stdout;
    expect(dump).toContain("Version:       \t2");
    expect(dump).toContain("argon2id");
    expect(dump).toContain("aes-xts-plain64");
    expect(await testKey(key)).toBe(0);
    expect(await testKey(wrongKey)).not.toBe(0);
    expect((await run("stat", ["-c", "%a", image])).stdout.trim()).toBe("600");
  });

  it.skipIf(!hasDm)("keeps data encrypted at rest and readable only with the key", async () => {
    const p = store.paths(owner);
    // acquire() above left it mounted.
    expect((await run("mountpoint", ["-q", p.mount])).code).toBe(0);
    expect((await run("stat", ["-c", "%u", p.mount])).stdout.trim()).toBe("1000");
    await run("sh", ["-c", `echo ${marker} > ${p.mount}/note.txt && sync`]);

    await store.release(owner);
    expect((await run("mountpoint", ["-q", p.mount])).code).not.toBe(0);
    expect((await run("cryptsetup", ["status", p.mapper])).code).not.toBe(0);
    // The plaintext must not appear anywhere in the container file.
    expect((await run("grep", ["-c", "-a", marker, p.image])).stdout.trim()).toBe("0");

    await expect(store.acquire(owner, Buffer.from(wrongKey), 1)).rejects.toThrow();
    await store.acquire(owner, Buffer.from(key), 1);
    expect((await run("cat", [`${p.mount}/note.txt`])).stdout.trim()).toBe(marker);
    await store.release(owner);
  });
});
