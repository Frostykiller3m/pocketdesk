"use client";

import { useState } from "react";
import { clearSnapshot } from "@/lib/offline/snapshot";

/** Wipes this browser's traces of Pocketdesk, then revokes the Lab session server-side. */
export async function wipeBrowser(): Promise<void> {
  // Clipboard can hold code copied out of a workspace; this click is the user gesture we need.
  await navigator.clipboard?.writeText("").catch(() => undefined);
  await fetch("/api/logout", { method: "POST", cache: "no-store" }).catch(() => undefined);
  if ("caches" in window) for (const k of await caches.keys()) await caches.delete(k);
  await clearSnapshot();
  const dbs = (await indexedDB.databases?.().catch(() => [])) ?? [];
  await Promise.all(
    dbs.map(
      (d) =>
        new Promise<void>((resolve) => {
          if (!d.name) return resolve();
          const r = indexedDB.deleteDatabase(d.name);
          r.onsuccess = r.onerror = r.onblocked = () => resolve();
        }),
    ),
  );
  for (const r of (await navigator.serviceWorker?.getRegistrations()) ?? []) await r.unregister();
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    /* storage may be disabled */
  }
}

export function LabSignOut() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void wipeBrowser().finally(() => window.location.replace("/login?bye=1"));
      }}
      className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white hover:bg-zinc-700 disabled:opacity-50"
    >
      {busy ? "Signing out…" : "Sign out and wipe this browser"}
    </button>
  );
}
