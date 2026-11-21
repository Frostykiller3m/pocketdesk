import webpush from "web-push";
import type { PushMessage, PushSender } from "./push";

/** Real sender (VAPID, RFC 8291 encryption) — no Firebase account needed. */
export class WebPushSender implements PushSender {
  constructor(private readonly vapid: { publicKey: string; privateKey: string; subject: string }) {}

  async send(
    sub: { endpoint: string; p256dh: string; auth: string },
    message: PushMessage,
  ): Promise<"ok" | "gone"> {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(message),
        { vapidDetails: this.vapid, TTL: 60 * 60, urgency: "normal" },
      );
      return "ok";
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) return "gone";
      throw err;
    }
  }
}

/** From VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT; null (push off) if unset. */
export function senderFromEnv(
  env: Record<string, string | undefined> = process.env,
): WebPushSender | null {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey } = env;
  if (!publicKey || !privateKey) return null;
  return new WebPushSender({
    publicKey,
    privateKey,
    subject: env.VAPID_SUBJECT ?? "mailto:admin@pocketdesk.localhost",
  });
}
