import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { pushSubscriptions, users } from "../db/schema";

export type PushType = "build" | "autostop" | "recap" | "approval";
export type PushPrefs = Record<PushType, boolean>;

/** What the browser hands us from PushManager.subscribe(). */
export const PushSubscriptionInput = z.object({
  endpoint: z
    .string()
    .url()
    .max(2048)
    .refine((u) => u.startsWith("https://"), "Push endpoints are https"),
  keys: z.object({ p256dh: z.string().min(1).max(256), auth: z.string().min(1).max(64) }),
});

export const PushPrefsInput = z
  .object({ build: z.boolean(), autostop: z.boolean(), recap: z.boolean(), approval: z.boolean() })
  .partial();

/** Kept small and free of secrets: push services relay it (encrypted, but still). */
export interface PushMessage {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export interface PushSender {
  /** Returns "gone" if the push service says the subscription no longer exists. */
  send(
    sub: { endpoint: string; p256dh: string; auth: string },
    message: PushMessage,
  ): Promise<"ok" | "gone">;
}

export class PushService {
  constructor(
    private readonly db: Db,
    private readonly sender: PushSender | null,
  ) {}

  get configured(): boolean {
    return this.sender !== null;
  }

  async subscribe(userId: string, input: unknown): Promise<void> {
    const sub = PushSubscriptionInput.parse(input);
    await this.db
      .insert(pushSubscriptions)
      .values({ userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: { userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth },
      });
  }

  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    const rows = await this.db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, endpoint));
    if (rows[0]?.userId === userId)
      await this.db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
  }

  async unsubscribeAll(userId: string): Promise<void> {
    await this.db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
  }

  async prefs(userId: string): Promise<PushPrefs> {
    const [u] = await this.db
      .select({ p: users.pushPrefs })
      .from(users)
      .where(eq(users.id, userId));
    // Types added later default to on.
    return { build: true, autostop: true, recap: true, approval: true, ...(u?.p ?? {}) };
  }

  async setPrefs(userId: string, input: unknown): Promise<PushPrefs> {
    const next = { ...(await this.prefs(userId)), ...PushPrefsInput.parse(input) };
    await this.db.update(users).set({ pushPrefs: next }).where(eq(users.id, userId));
    return next;
  }

  async devices(userId: string): Promise<number> {
    return (
      await this.db
        .select({ id: pushSubscriptions.id })
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, userId))
    ).length;
  }

  /** Send to every device of the user, if they want this type. Never throws. */
  async notify(userId: string, type: PushType, message: PushMessage): Promise<number> {
    if (!this.sender) return 0;
    try {
      if (!(await this.prefs(userId))[type]) return 0;
      const subs = await this.db
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, userId));
      let sent = 0;
      for (const s of subs) {
        const r = await this.sender.send(s, message).catch(() => "ok" as const);
        if (r === "gone")
          await this.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
        else sent++;
      }
      return sent;
    } catch (err) {
      console.error("[pocketdesk] push failed:", (err as Error).message);
      return 0;
    }
  }
}
