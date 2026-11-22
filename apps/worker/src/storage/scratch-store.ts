import { randomBytes } from "node:crypto";
// POSIX paths always: these are Linux host paths (also when the tests run on Windows).
import { join } from "node:path/posix";
import { closeLuksVolume, openLuksVolume, type LuksVolume } from "./luks.js";
import { must, type Runner } from "./runner.js";

export interface ScratchStore {
  /** Create an empty scratch volume for one session. Returns the host path to bind at /scratch. */
  create(workspaceId: string, sizeGb: number): Promise<string>;
  /** Destroy it: nothing is recoverable afterwards. Safe to call when it doesn't exist. */
  destroy(workspaceId: string): Promise<void>;
}

function safeWs(id: string): string {
  if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(id)) throw new Error("invalid workspace id");
  return id;
}

/**
 * Per-session scratch on disk, encrypted with a random key that exists only in memory for the
 * moment it takes to unlock the volume. Once the volume is closed (or the host loses power) the
 * data is unreadable; destroy() also erases the LUKS key slots and deletes the file.
 */
export class LuksScratchStore implements ScratchStore {
  constructor(
    private readonly run: Runner,
    private readonly dir = "/var/lib/pocketdesk",
  ) {}

  paths(workspaceId: string): LuksVolume {
    const w = safeWs(workspaceId);
    return {
      image: join(this.dir, "scratch", `${w}.luks`),
      mapper: `pdscratch-${w}`,
      device: `/dev/mapper/pdscratch-${w}`,
      mount: join(this.dir, "scratch-mnt", w),
    };
  }

  async create(workspaceId: string, sizeGb: number): Promise<string> {
    const p = this.paths(workspaceId);
    await this.destroy(workspaceId); // a leftover from a crash is never reused
    await must(this.run, "mkdir", ["-p", "-m", "0700", join(this.dir, "scratch")]);
    await must(this.run, "mkdir", ["-p", "-m", "0755", p.mount]);
    const key = randomBytes(32);
    try {
      await openLuksVolume(this.run, p, key, sizeGb, { fastKdf: true });
    } finally {
      key.fill(0); // nobody, including us, can unlock it again
    }
    return p.mount;
  }

  async destroy(workspaceId: string): Promise<void> {
    const p = this.paths(workspaceId);
    await closeLuksVolume(this.run, p);
    if ((await this.run("test", ["-f", p.image])).code === 0) {
      await must(this.run, "cryptsetup", ["luksErase", "--batch-mode", p.image]);
      await must(this.run, "rm", ["-f", p.image]);
    }
    await this.run("rmdir", [p.mount]);
  }
}
