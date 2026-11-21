import { must, type Runner } from "./runner.js";
import { safeOwner } from "./home-store.js";

export interface BackupStore {
  /** Back up the (closed, encrypted) home container file. Keeps the last `keep` snapshots. */
  backup(ownerId: string, imagePath: string): Promise<void>;
  /** Restore the latest backup of the container file. Returns false if there is none. */
  restore(ownerId: string, imagePath: string): Promise<boolean>;
  /** Delete every snapshot of the owner. Returns how many were deleted. */
  purge(ownerId: string): Promise<number>;
}

/**
 * restic backups of the LUKS container file, one repository per owner:
 *   <base>/homes/<owner>     (base = local path, or s3:https://host/bucket with AWS_* env)
 * What's stored is already LUKS ciphertext; restic adds its own encryption with BACKUP_PASSWORD.
 * Unchanged sectors encrypt identically, so restic still deduplicates between snapshots.
 * The password reaches restic on stdin (--password-command cat reads it by fd; /dev/stdin can't be
 * opened when stdin is a socket, as with Node child processes), never argv or env.
 */
export class ResticBackupStore implements BackupStore {
  constructor(
    private readonly run: Runner,
    private readonly base: string,
    private readonly password: Buffer,
    private readonly keep = 3,
  ) {
    if (password.length < 16) throw new Error("BACKUP_PASSWORD must be at least 16 characters");
  }

  repo(ownerId: string): string {
    return `${this.base.replace(/\/+$/, "")}/homes/${safeOwner(ownerId)}`;
  }

  private restic(ownerId: string, args: string[]) {
    return this.run(
      "restic",
      ["-r", this.repo(ownerId), "--password-command", "cat", "--no-cache", "--quiet", ...args],
      {
        input: this.password,
      },
    );
  }
  private async must(ownerId: string, args: string[]) {
    const r = await this.restic(ownerId, args);
    if (r.code !== 0) throw new Error(`restic ${args[0]} failed (exit ${r.code})`);
    return r;
  }

  private async ensureRepo(ownerId: string): Promise<void> {
    if ((await this.restic(ownerId, ["cat", "config"])).code === 0) return;
    await this.must(ownerId, ["init"]);
  }

  async backup(ownerId: string, imagePath: string): Promise<void> {
    if ((await this.run("test", ["-f", imagePath])).code !== 0) return;
    await this.ensureRepo(ownerId);
    await this.must(ownerId, [
      "backup",
      "--quiet",
      "--host",
      "pocketdesk",
      "--tag",
      `owner:${safeOwner(ownerId)}`,
      imagePath,
    ]);
    await this.must(ownerId, [
      "forget",
      "--quiet",
      "--host",
      "pocketdesk",
      "--keep-last",
      String(this.keep),
      "--prune",
    ]);
  }

  async restore(ownerId: string, imagePath: string): Promise<boolean> {
    if ((await this.restic(ownerId, ["cat", "config"])).code !== 0) return false;
    const snaps = await this.must(ownerId, ["snapshots", "--json", "--latest", "1"]);
    if (((JSON.parse(snaps.stdout || "[]") as unknown[]) ?? []).length === 0) return false;
    await this.must(ownerId, ["restore", "latest", "--target", "/", "--include", imagePath]);
    await must(this.run, "test", ["-f", imagePath]);
    return true;
  }

  async purge(ownerId: string): Promise<number> {
    if ((await this.restic(ownerId, ["cat", "config"])).code !== 0) return 0;
    const snaps = JSON.parse(
      (await this.must(ownerId, ["snapshots", "--json"])).stdout || "[]",
    ) as { id: string }[];
    if (snaps.length > 0)
      await this.must(ownerId, ["forget", "--prune", ...snaps.map((s) => s.id)]);
    return snaps.length;
  }
}
