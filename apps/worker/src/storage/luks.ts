import { must, type Runner } from "./runner.js";

export const HOME_UID = 1000;

export interface LuksVolume {
  image: string;
  mapper: string;
  device: string;
  mount: string;
}

/** Create (if needed), unlock and mount a LUKS2 file. The key goes to cryptsetup on stdin only. */
export async function openLuksVolume(
  run: Runner,
  v: LuksVolume,
  key: Buffer,
  sizeGb: number,
  opts: { pbkdfMemoryKb?: number; fastKdf?: boolean } = {},
): Promise<{ created: boolean }> {
  const exists = (await run("test", ["-f", v.image])).code === 0;
  if (!exists) {
    await must(run, "truncate", ["-s", `${sizeGb}G`, v.image]);
    await must(run, "chmod", ["0600", v.image]);
    const kdf = opts.fastKdf
      ? // Throwaway random 256-bit keys don't need a slow KDF (nothing to brute-force).
        ["--pbkdf", "pbkdf2", "--pbkdf-force-iterations", "1000"]
      : [
          "--pbkdf",
          "argon2id",
          ...(opts.pbkdfMemoryKb ? ["--pbkdf-memory", String(opts.pbkdfMemoryKb)] : []),
        ];
    await must(
      run,
      "cryptsetup",
      [
        "luksFormat",
        "--type",
        "luks2",
        "--batch-mode",
        "--cipher",
        "aes-xts-plain64",
        "--key-size",
        "512",
        ...kdf,
        "--key-file",
        "-",
        v.image,
      ],
      key,
    );
  }
  // cryptsetup attaches a loop device for the file automatically (and frees it on close).
  await must(
    run,
    "cryptsetup",
    ["open", "--type", "luks2", "--key-file", "-", v.image, v.mapper],
    key,
  );
  try {
    const hasFs = (await run("blkid", ["-o", "value", "-s", "TYPE", v.device])).code === 0;
    if (!hasFs) {
      await must(run, "mkfs.ext4", [
        "-q",
        "-m",
        "0",
        "-E",
        `root_owner=${HOME_UID}:${HOME_UID}`,
        v.device,
      ]);
    }
    await must(run, "mount", ["-o", "nodev,nosuid", v.device, v.mount]);
  } catch (err) {
    await run("cryptsetup", ["close", v.mapper]); // never leave it unlocked on failure
    throw err;
  }
  return { created: !exists };
}

/** Unmount and lock. Safe to call when already closed. */
export async function closeLuksVolume(
  run: Runner,
  v: Pick<LuksVolume, "mapper" | "mount">,
): Promise<void> {
  if ((await run("mountpoint", ["-q", v.mount])).code === 0) await must(run, "umount", [v.mount]);
  if ((await run("cryptsetup", ["status", v.mapper])).code === 0)
    await must(run, "cryptsetup", ["close", v.mapper]);
}
