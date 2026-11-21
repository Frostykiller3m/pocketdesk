"use client";

import { useEffect, useState } from "react";
import { isLab } from "@/lib/offline/snapshot";

type Prefs = { build: boolean; autostop: boolean; recap: boolean; approval: boolean };
interface Status {
  configured: boolean;
  publicKey: string | null;
  prefs: Prefs;
  devices: number;
}

const LABELS: Record<keyof Prefs, string> = {
  build: "Setup finished",
  autostop: "Auto-stop in 5 min",
  recap: "Recap ready",
  approval: "AI app needs approval",
};

async function send(method: string, body?: unknown) {
  const r = await fetch("/api/push", {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (!r.ok)
    throw new Error(
      ((await r.json().catch(() => ({}))) as { message?: string }).message ?? "Push request failed",
    );
  return r.status === 204 ? null : ((await r.json()) as unknown);
}

/** Notifications on this device. Personal devices only; hidden in Lab mode. */
export function PushSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [personal, setPersonal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supported =
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    !isLab();

  const load = async () => {
    setStatus((await send("GET")) as Status);
    const reg = await navigator.serviceWorker.getRegistration();
    setSubscribed(!!(await reg?.pushManager.getSubscription()));
  };
  useEffect(() => {
    if (supported) void load().catch(() => undefined);
  }, [supported]);

  if (!supported || !status?.configured || !status.publicKey) return null;

  async function enable() {
    setError(null);
    try {
      if ((await Notification.requestPermission()) !== "granted")
        throw new Error("Notifications are blocked in this browser");
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: status!.publicKey!, // base64url is accepted as-is
      });
      await send("POST", { subscription: sub.toJSON(), personal: true });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function disable() {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await send("DELETE", { endpoint: sub.endpoint }).catch(() => undefined);
      await sub.unsubscribe();
    }
    await load();
  }

  async function toggle(k: keyof Prefs, on: boolean) {
    setStatus((s) => (s ? { ...s, prefs: { ...s.prefs, [k]: on } } : s));
    await send("PATCH", { [k]: on }).catch((e: Error) => setError(e.message));
  }

  return (
    <section className="flex flex-col gap-2 rounded-lg border border-zinc-200 bg-white p-4 text-sm">
      <p className="font-medium">Notifications</p>
      {subscribed ? (
        <>
          <div className="flex flex-wrap gap-4">
            {(Object.keys(LABELS) as (keyof Prefs)[]).map((k) => (
              <label key={k} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={status.prefs[k]}
                  onChange={(e) => void toggle(k, e.target.checked)}
                />
                {LABELS[k]}
              </label>
            ))}
          </div>
          <button onClick={() => void disable()} className="w-fit text-xs underline">
            Turn off on this device
          </button>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={personal}
              onChange={(e) => setPersonal(e.target.checked)}
            />
            This is my own device (not a shared or lab computer)
          </label>
          <button
            disabled={!personal}
            onClick={() => void enable()}
            className="rounded-md bg-zinc-900 px-3 py-1.5 text-white disabled:opacity-40"
          >
            Turn on
          </button>
        </div>
      )}
      {error && <p className="text-red-700">{error}</p>}
    </section>
  );
}
