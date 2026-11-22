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
import { LuksScratchStore } from "./scratch-store.js";
import { ResticBackupStore } from "./backup-store.js";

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

describe.skipIf(!enabled)("LuksHomeStore.burn (real cryptsetup)", () => {
  const run = makeRunner({ sudo: true });
  const owner = `burn-${Date.now().toString(36)}`;
  const key = randomBytes(32);
  let dir = "";
  let store: LuksHomeStore;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "pd-burn-"));
    store = new LuksHomeStore(run, dir, { pbkdfMemoryKb: 32 * 1024 });
  });
  afterAll(async () => {
    await run("rm", ["-rf", dir]);
  });

  it("after burn the key no longer opens anything and the file is gone", async () => {
    await store.acquire(owner, Buffer.from(key), 1).catch((err: Error) => {
      if (hasDm) throw err;
    });
    const image = store.paths(owner).image;
    const unlocks = async () =>
      (
        await run("cryptsetup", ["open", "--test-passphrase", "--key-file", "-", image], {
          input: key,
        })
      ).code === 0;
    expect(await unlocks()).toBe(true);

    // Keep a copy of the container to prove the erase itself makes the key useless.
    await run("cp", [image, `${image}.copy`]);
    await run("cryptsetup", ["luksErase", "--batch-mode", `${image}.copy`]);
    expect(
      (
        await run("cryptsetup", ["open", "--test-passphrase", "--key-file", "-", `${image}.copy`], {
          input: key,
        })
      ).code,
    ).not.toBe(0);
    await run("rm", ["-f", `${image}.copy`]);

    const report = await store.burn(owner, 1);
    expect(report).toMatchObject({
      storage: "luks",
      existed: true,
      keySlotsErased: 1,
      fullPasses: 1,
      deleted: true,
    });
    expect((await run("test", ["-e", image])).code).not.toBe(0);
    expect((await run("cryptsetup", ["status", store.paths(owner).mapper])).code).not.toBe(0);
    // Format + a copy of the 1 GiB container + one full fsync'd random pass: well over the
    // default 20 s on a CI runner's disk.
  }, 180_000);
});

describe.skipIf(!enabled)("LuksScratchStore (real cryptsetup)", () => {
  const run = makeRunner({ sudo: true });
  const ws = `scr-${Date.now().toString(36)}`;
  let dir = "";
  let store: LuksScratchStore;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "pd-scratch-"));
    store = new LuksScratchStore(run, dir);
  });
  afterAll(async () => {
    await store.destroy(ws).catch(() => undefined);
    await run("rm", ["-rf", dir]);
  });

  it("creates a real LUKS2 scratch volume and destroy leaves nothing behind", async () => {
    const created = await store.create(ws, 1).catch((err: Error) => {
      if (hasDm) throw err;
      return null; // without device-mapper only the unlock step can fail
    });
    const p = store.paths(ws);
    expect((await run("cryptsetup", ["isLuks", p.image])).code).toBe(0);

    if (created) {
      const marker = `SCRATCH-${randomBytes(8).toString("hex")}`;
      await run("sh", ["-c", `echo ${marker} > ${created}/data.txt && sync`]);
      expect((await run("cat", [`${created}/data.txt`])).stdout.trim()).toBe(marker);
    }

    await store.destroy(ws);
    expect((await run("test", ["-e", p.image])).code).not.toBe(0);
    expect((await run("cryptsetup", ["status", p.mapper])).code).not.toBe(0);
    expect((await run("mountpoint", ["-q", p.mount])).code).not.toBe(0);
  });
});

describe.skipIf(!enabled)("ResticBackupStore (real restic)", () => {
  const run = makeRunner({ sudo: true });
  const owner = `bk-${Date.now().toString(36)}`;
  let dir = "";
  let store: ResticBackupStore;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "pd-restic-"));
    store = new ResticBackupStore(
      run,
      join(dir, "repo"),
      Buffer.from(randomBytes(24).toString("hex")),
    );
  });
  afterAll(async () => {
    await run("rm", ["-rf", dir]);
  });

  it("backs up a file, keeps 3 snapshots, restores it byte-for-byte, and purges", async () => {
    const image = join(dir, "homes", `${owner}.luks`);
    await run("mkdir", ["-p", join(dir, "homes")]);
    const content = randomBytes(256 * 1024).toString("hex");
    await run("sh", ["-c", `cat > ${image}`], { input: Buffer.from(content) });
    for (let i = 0; i < 4; i++) {
      await run("sh", ["-c", `printf 'v${i}' >> ${image}`]);
      await store.backup(owner, image);
    }
    const snaps = await run(
      "restic",
      [
        "-r",
        store.repo(owner),
        "--password-command",
        "cat",
        "--no-cache",
        "--quiet",
        "snapshots",
        "--json",
      ],
      {
        input: (store as unknown as { password: Buffer }).password,
      },
    );
    expect((JSON.parse(snaps.stdout) as unknown[]).length).toBe(3);

    const before = (await run("sha256sum", [image])).stdout.split(" ")[0];
    await run("rm", ["-f", image]);
    expect(await store.restore(owner, image)).toBe(true);
    expect((await run("sha256sum", [image])).stdout.split(" ")[0]).toBe(before);
    // The repository holds ciphertext only.
    expect(
      (await run("grep", ["-r", "-a", "-c", "-F", content.slice(0, 64), join(dir, "repo")])).stdout,
    ).not.toMatch(/:[1-9]/);

    expect(await store.purge(owner)).toBe(3);
    expect(await store.restore(owner, image + ".x")).toBe(false);
  });
});
