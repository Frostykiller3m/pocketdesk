// POSIX paths always: these are Linux host paths (also when the tests run on Windows).
import { join } from "node:path/posix";
import { closeLuksVolume, HOME_UID, openLuksVolume, type LuksVolume } from "./luks.js";
import type { BackupStore } from "./backup-store.js";
import { must, type Runner } from "./runner.js";

export { HOME_UID };

/** Where a user's home lives while their workspaces run. */
export type HomeMount = { kind: "volume"; name: string } | { kind: "bind"; path: string };

/** What a burn actually did. Becomes part of the user's wipe certificate. */
export interface BurnReport {
  storage: "volume" | "luks";
  existed: boolean;
  /** LUKS key slots that held a key before luksErase (0 for volumes). */
  keySlotsErased: number;
  /** Bytes of the LUKS header area overwritten with random data. */
  headerBytesOverwritten: number;
  /** Full random-data passes over the whole container file. */
  fullPasses: number;
  bytesOverwritten: number;
  deleted: boolean;
  /** Backup snapshots deleted (restic). */
  backupSnapshotsDeleted: number;
  method: string;
}

export interface HomeStore {
  readonly kind: "volume" | "luks";
  /** Make the home available (create on first use). `key` is zeroed by the caller afterwards. */
  acquire(ownerId: string, key: Buffer | undefined, sizeGb: number): Promise<HomeMount>;
  /** Called when the owner's last running workspace has stopped: lock the home. */
  release(ownerId: string): Promise<void>;
  /** Destroy the owner's home for good. Caller guarantees no workspace of the owner runs. */
  burn(ownerId: string, fullPasses: number): Promise<BurnReport>;
}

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
  constructor(
    private readonly ensureVolume: (name: string, ownerId: string) => Promise<void>,
    private readonly removeVolume: (name: string) => Promise<boolean> = async () => false,
  ) {}
  async acquire(ownerId: string): Promise<HomeMount> {
    const name = `pd-home-${safeOwner(ownerId)}`;
    await this.ensureVolume(name, ownerId);
    return { kind: "volume", name };
  }
  async release(): Promise<void> {}
  async burn(ownerId: string): Promise<BurnReport> {
    const existed = await this.removeVolume(`pd-home-${safeOwner(ownerId)}`);
    return {
      storage: "volume",
      existed,
      keySlotsErased: 0,
      headerBytesOverwritten: 0,
      fullPasses: 0,
      bytesOverwritten: 0,
      deleted: existed,
      backupSnapshotsDeleted: 0,
      method:
        "docker volume rm (dev storage: NOT encrypted at rest, so deleted data may be recoverable)",
    };
  }
}

/** LUKS2 headers (with key slots) live in the first 16 MiB of the container file. */
export const LUKS_HEADER_MIB = 16;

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
    private readonly opts: { pbkdfMemoryKb?: number; backups?: BackupStore } = {},
  ) {}

  paths(ownerId: string): LuksVolume {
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
      if (!(await this.isMounted(p.mount))) await this.openAndMount(ownerId, p, key, sizeGb);
      return { kind: "bind", path: p.mount };
    });
  }

  release(ownerId: string): Promise<void> {
    return this.serial(ownerId, async () => {
      await this.close(ownerId);
      // Back up the closed (consistent, encrypted) container file.
      await this.opts.backups?.backup(ownerId, this.paths(ownerId).image);
    });
  }

  burn(ownerId: string, fullPasses: number): Promise<BurnReport> {
    return this.serial(ownerId, async () => {
      const p = this.paths(ownerId);
      const passes = Math.max(0, Math.min(3, Math.floor(fullPasses)));
      await this.close(ownerId);
      const report: BurnReport = {
        storage: "luks",
        existed: false,
        keySlotsErased: 0,
        headerBytesOverwritten: 0,
        fullPasses: 0,
        bytesOverwritten: 0,
        deleted: false,
        backupSnapshotsDeleted: 0,
        method: "",
      };
      // Backups first: they're LUKS ciphertext too, but there's no reason to keep them.
      report.backupSnapshotsDeleted = (await this.opts.backups?.purge(ownerId)) ?? 0;
      if ((await this.run("test", ["-f", p.image])).code === 0) {
        report.existed = true;
        const dump = await this.run("cryptsetup", ["luksDump", p.image]);
        report.keySlotsErased = (
          dump.stdout.split("Tokens:")[0]?.match(/^\s+\d+: luks2$/gm) ?? []
        ).length;
        // 1. Crypto-shred: destroy every key slot. Without them the data is unreadable ciphertext.
        await must(this.run, "cryptsetup", ["luksErase", "--batch-mode", p.image]);
        // 2. Overwrite the header area too, in case a copy of the old slots survived somewhere.
        await must(this.run, "dd", [
          "if=/dev/urandom",
          `of=${p.image}`,
          "bs=1M",
          `count=${LUKS_HEADER_MIB}`,
          "conv=notrunc,fsync",
          "status=none",
        ]);
        report.headerBytesOverwritten = LUKS_HEADER_MIB * 1024 * 1024;
        // 3. Optional full passes (slow: writes the whole file each time).
        const size =
          Number((await must(this.run, "stat", ["-c", "%s", p.image])).stdout.trim()) || 0;
        const mib = Math.ceil(size / (1024 * 1024));
        for (let i = 0; i < passes; i++) {
          await must(this.run, "dd", [
            "if=/dev/urandom",
            `of=${p.image}`,
            "bs=1M",
            `count=${mib}`,
            "conv=notrunc,fsync",
            "status=none",
          ]);
          report.fullPasses++;
          report.bytesOverwritten += mib * 1024 * 1024;
        }
        report.bytesOverwritten += report.headerBytesOverwritten;
        await must(this.run, "rm", ["-f", p.image]);
        report.deleted = true;
      }
      await this.run("rmdir", [p.mount]);
      report.method =
        `cryptsetup luksErase (all key slots) + ${LUKS_HEADER_MIB} MiB random header overwrite` +
        (report.fullPasses ? ` + ${report.fullPasses} full random pass(es)` : "") +
        " + delete" +
        (this.opts.backups ? `; ${report.backupSnapshotsDeleted} backup snapshot(s) deleted` : "") +
        "; home key destroyed by the web app";
      return report;
    });
  }

  /** Unmount and lock. Safe to call when already closed. */
  async close(ownerId: string): Promise<void> {
    await closeLuksVolume(this.run, this.paths(ownerId));
  }

  private async isMounted(path: string): Promise<boolean> {
    return (await this.run("mountpoint", ["-q", path])).code === 0;
  }

  private async openAndMount(ownerId: string, p: LuksVolume, key: Buffer, sizeGb: number) {
    await must(this.run, "mkdir", ["-p", "-m", "0700", join(this.dir, "homes")]);
    await must(this.run, "mkdir", ["-p", "-m", "0755", p.mount]);
    // Host lost its copy (new machine, disk failure)? Bring back the latest backup first.
    if (this.opts.backups && (await this.run("test", ["-f", p.image])).code !== 0) {
      await this.opts.backups.restore(ownerId, p.image);
    }
    await openLuksVolume(this.run, p, key, sizeGb, this.opts);
  }
}
