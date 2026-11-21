import { and, eq, isNull } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import type { Db } from "../db/client";
import { users } from "../db/schema";
import { unwrap, wrap } from "./wrap";

const context = (userId: string) => `pocketdesk:home-key:${userId}`;

/**
 * The user's 32-byte home key, created on first use. Only ever leaves the web app (unwrapped)
 * in the start request to the worker. Callers should zero the returned Buffer when done.
 */
export async function getOrCreateHomeKey(db: Db, master: Buffer, userId: string): Promise<Buffer> {
  const [row] = await db
    .select({ w: users.homeKeyWrapped })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) throw new Error("user not found");
  if (row.w) return unwrap(master, row.w, context(userId));

  const key = randomBytes(32);
  // Only set it if still empty, so two concurrent first starts can't create two different keys.
  const updated = await db
    .update(users)
    .set({ homeKeyWrapped: wrap(master, key, context(userId)) })
    .where(and(eq(users.id, userId), isNull(users.homeKeyWrapped)))
    .returning({ id: users.id });
  if (updated.length === 1) return key;
  key.fill(0);
  return getOrCreateHomeKey(db, master, userId);
}
