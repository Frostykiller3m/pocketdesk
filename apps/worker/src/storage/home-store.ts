import { join } from "node:path";
import { must, type Runner } from "./runner.js";

/** Where a user's home lives while their workspaces run. */
export type HomeMount = { kind: "volume"; name: string } | { kind: "bind"; path: string };

export interface HomeStore {
  readonly kind: "volume" | "luks";
  /** Make the home available (create on first use). `key` is zeroed by the caller afterwards. */
  acquire(ownerId: string, key: Buffer | undefined, sizeGb: number): Promise<HomeMount>;
  /** Called when the owner's last running workspace has stopped: lock the home. */
  release(ownerId: string): Promise<void>;
}

export const HOME_UID = 1000;

export function safeOwner(ownerId: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(ownerId)) throw new Error("invalid owner id");
  return ownerId;
}

/**
 * Plain Docker named volume. Not encrypted at rest: for local development (and Docker Desktop,
 * which can't do LUKS). Production hosts use LuksHomeStore.
 */
export class VolumeHomeStore implements HomeStore {
  readonly kind = "volume" as const;
  constructor(private readonly ensureVolume: (name: string, ownerId: string) => Promise<void>) {}
  async acquire(ownerId: string): Promise<HomeMount> {
    const name = `pd-home-${safeOwner(ownerId)}`;
    await this.ensureVolume(name, ownerId);
    return { kind: "volume", name };
  }
  async release(): Promise<void> {}
}

/**
 * Per-user LUKS2 container file, opened only while at least one of the user's workspaces runs.
 *   <dir>/homes/<owner>.luks   encrypted, sparse file (the only thing on disk)
 *   /dev/mapper/pdhome-<owner> unlocked device (exists only while open)
 *   <dir>/mnt/<owner>          ext4 mount bound into the workspace at /home/pocketdesk
 * The user's home key is the LUKS passphrase. It reaches cryptsetup on stdin only.
 */
export class LuksHomeStore implements HomeStore {
  readonly kind = "luks" as const;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly run: Runner,
    private readonly dir = "/var/lib/pocketdesk",
    private readonly opts: { pbkdfMemoryKb?: number } = {},
  ) {}

  paths(ownerId: string) {
    const o = safeOwner(ownerId);
    return {
      image: join(this.dir, "homes", `${o}.luks`),
      mapper: `pdhome-${o}`,
      device: `/dev/mapper/pdhome-${o}`,
      mount: join(this.dir, "mnt", o),
    };
  }

  private serial<T>(ownerId: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.locks.get(ownerId) ?? Promise.resolve()).catch(() => undefined).then(fn);
    this.locks.set(ownerId, next);
    return next.finally(() => {
      if (this.locks.get(ownerId) === next) this.locks.delete(ownerId);
    });
  }

  acquire(ownerId: string, key: Buffer | undefined, sizeGb: number): Promise<HomeMount> {
    return this.serial(ownerId, async () => {
      if (!key || key.length < 32) throw new Error("home key required");
      const p = this.paths(ownerId);
      if (!(await this.isMounted(p.mount))) await this.openAndMount(p, key, sizeGb);
      return { kind: "bind", path: p.mount };
    });
  }

  release(ownerId: string): Promise<void> {
    return this.serial(ownerId, () => this.close(ownerId));
  }

  /** Unmount and lock. Safe to call when already closed. */
  async close(ownerId: string): Promise<void> {
    const p = this.paths(ownerId);
    if (await this.isMounted(p.mount)) await must(this.run, "umount", [p.mount]);
    if ((await this.run("cryptsetup", ["status", p.mapper])).code === 0) {
      await must(this.run, "cryptsetup", ["close", p.mapper]);
    }
  }

  private async isMounted(path: string): Promise<boolean> {
    return (await this.run("mountpoint", ["-q", path])).code === 0;
  }

  private async openAndMount(p: ReturnType<LuksHomeStore["paths"]>, key: Buffer, sizeGb: number) {
    await must(this.run, "mkdir", ["-p", "-m", "0700", join(this.dir, "homes")]);
    await must(this.run, "mkdir", ["-p", "-m", "0755", p.mount]);

    const exists = (await this.run("test", ["-f", p.image])).code === 0;
    if (!exists) {
      await must(this.run, "truncate", ["-s", `${sizeGb}G`, p.image]);
      await must(this.run, "chmod", ["0600", p.image]);
      await must(
        this.run,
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
          "--pbkdf",
          "argon2id",
          ...(this.opts.pbkdfMemoryKb ? ["--pbkdf-memory", String(this.opts.pbkdfMemoryKb)] : []),
          "--key-file",
          "-",
          p.image,
        ],
        key,
      );
    }

    // cryptsetup attaches a loop device for the file automatically (and frees it on close).
    await must(
      this.run,
      "cryptsetup",
      ["open", "--type", "luks2", "--key-file", "-", p.image, p.mapper],
      key,
    );
    try {
      const hasFs = (await this.run("blkid", ["-o", "value", "-s", "TYPE", p.device])).code === 0;
      if (!hasFs) {
        await must(this.run, "mkfs.ext4", [
          "-q",
          "-m",
          "0",
          "-E",
          `root_owner=${HOME_UID}:${HOME_UID}`,
          p.device,
        ]);
      }
      await must(this.run, "mount", ["-o", "nodev,nosuid", p.device, p.mount]);
    } catch (err) {
      await this.run("cryptsetup", ["close", p.mapper]); // never leave it unlocked on failure
      throw err;
    }
  }
}
