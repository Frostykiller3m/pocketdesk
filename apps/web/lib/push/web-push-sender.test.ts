import { createECDH, randomBytes } from "node:crypto";
import webpush from "web-push";
import { afterEach, describe, expect, it, vi } from "vitest";
import { senderFromEnv, WebPushSender } from "./web-push-sender";

const client = createECDH("prime256v1");
client.generateKeys();
const sub = {
  endpoint: "https://push.example.com/send/abc",
  p256dh: client.getPublicKey().toString("base64url"),
  auth: randomBytes(16).toString("base64url"),
};
const vapid = webpush.generateVAPIDKeys();
const msg = { title: "hi", body: "secret-free", url: "/", tag: "t" };
afterEach(() => vi.restoreAllMocks());

describe("WebPushSender", () => {
  const sender = new WebPushSender({ ...vapid, subject: "mailto:t@example.com" });

  it("builds an encrypted (aes128gcm) request with a VAPID signature for a browser key", () => {
    const req = webpush.generateRequestDetails(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(msg),
      { vapidDetails: { ...vapid, subject: "mailto:t@example.com" } },
    );
    expect(req.headers["Content-Encoding"]).toBe("aes128gcm");
    expect(String(req.headers.Authorization)).toMatch(/^vapid t=.+, k=/);
    expect(req.body!.toString()).not.toContain("secret-free");
  });

  it("maps 404/410 to gone and rethrows other failures", async () => {
    const spy = vi.spyOn(webpush, "sendNotification");
    spy.mockResolvedValueOnce({ statusCode: 201, body: "", headers: {} });
    expect(await sender.send(sub, msg)).toBe("ok");
    spy.mockRejectedValueOnce(Object.assign(new Error("gone"), { statusCode: 410 }));
    expect(await sender.send(sub, msg)).toBe("gone");
    spy.mockRejectedValueOnce(Object.assign(new Error("boom"), { statusCode: 500 }));
    await expect(sender.send(sub, msg)).rejects.toThrow("boom");
    expect(spy.mock.calls[0]![2]).toMatchObject({ TTL: 3600 });
  });

  it("is off unless both VAPID keys are set", () => {
    expect(senderFromEnv({})).toBeNull();
    expect(
      senderFromEnv({ VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey }),
    ).not.toBeNull();
  });
});
