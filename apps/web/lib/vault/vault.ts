import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../auth/audit";
import { unwrap, wrap } from "../crypto/wrap";
import type { Db } from "../db/client";
import { vaultSecrets } from "../db/schema";
import { ServiceError } from "../workspaces/service";

// Must match the worker's rules (apps/worker/src/workspaces/secrets.ts).
const RESERVED = new Set([
  "HOME",
  "PATH",
  "USER",
  "SHELL",
  "PWD",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "BASH_ENV",
  "ENV",
]);
export const MAX_SECRETS = 50;
export const MAX_SECRET_BYTES = 4096;

export const SecretName = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]{0,63}$/, "Use UPPER_CASE letters, digits and _")
  .refine((n) => !RESERVED.has(n) && !n.startsWith("POCKETDESK_"), "That name is reserved");

export const SetSecretInput = z.object({
  name: SecretName,
  value: z
    .string()
    .min(1)
    .refine((v) => Buffer.byteLength(v) <= MAX_SECRET_BYTES, `At most ${MAX_SECRET_BYTES} bytes`),
});

const ctx = (userId: string, name: string) => `pocketdesk:vault:${userId}:${name}`;

/** Names only. Values never leave the server except into the user's running workspace. */
export interface SecretInfo {
  name: string;
  updatedAt: string;
}

export class Vault {
  constructor(
    private readonly db: Db,
    private readonly master: () => Buffer,
  ) {}

  async list(userId: string): Promise<SecretInfo[]> {
    const rows = await this.db
      .select({ name: vaultSecrets.name, updatedAt: vaultSecrets.updatedAt })
      .from(vaultSecrets)
      .where(eq(vaultSecrets.userId, userId))
      .orderBy(asc(vaultSecrets.name));
    return rows.map((r) => ({ name: r.name, updatedAt: r.updatedAt.toISOString() }));
  }

  async set(userId: string, input: unknown): Promise<SecretInfo> {
    const parsed = SetSecretInput.safeParse(input);
    if (!parsed.success)
      throw new ServiceError("invalid", parsed.error.issues[0]?.message ?? "Invalid secret");
    const { name, value } = parsed.data;
    const existing = await this.list(userId);
    if (!existing.some((s) => s.name === name) && existing.length >= MAX_SECRETS) {
      throw new ServiceError("limit", `You can store up to ${MAX_SECRETS} secrets`);
    }
    const valueWrapped = wrap(this.master(), Buffer.from(value), ctx(userId, name));
    const now = new Date();
    await this.db
      .insert(vaultSecrets)
      .values({ userId, name, valueWrapped, updatedAt: now })
      .onConflictDoUpdate({
        target: [vaultSecrets.userId, vaultSecrets.name],
        set: { valueWrapped, updatedAt: now },
      });
    await recordAudit(this.db, { userId, action: "vault.secret_set", target: name });
    return { name, updatedAt: now.toISOString() };
  }

  async remove(userId: string, name: string): Promise<void> {
    if (!SecretName.safeParse(name).success)
      throw new ServiceError("not_found", "Secret not found");
    const deleted = await this.db
      .delete(vaultSecrets)
      .where(and(eq(vaultSecrets.userId, userId), eq(vaultSecrets.name, name)))
      .returning({ id: vaultSecrets.id });
    if (deleted.length === 0) throw new ServiceError("not_found", "Secret not found");
    await recordAudit(this.db, { userId, action: "vault.secret_deleted", target: name });
  }

  /** Decrypted values, for the start request to the worker only. */
  async reveal(userId: string): Promise<Record<string, string>> {
    const rows = await this.db.select().from(vaultSecrets).where(eq(vaultSecrets.userId, userId));
    const out: Record<string, string> = {};
    for (const r of rows)
      out[r.name] = unwrap(this.master(), r.valueWrapped, ctx(userId, r.name)).toString();
    return out;
  }

  async removeAll(userId: string): Promise<number> {
    const deleted = await this.db
      .delete(vaultSecrets)
      .where(eq(vaultSecrets.userId, userId))
      .returning({ id: vaultSecrets.id });
    return deleted.length;
  }
}
