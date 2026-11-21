"use client";

import { useEffect, useState } from "react";
import { loadSnapshot, type Snapshot } from "@/lib/offline/snapshot";

/** Last known workspace list and recaps, from IndexedDB. */
export function OfflineView() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  useEffect(() => {
    void loadSnapshot().then(setSnap);
  }, []);
  if (!snap?.savedAt) return null;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-zinc-500">
        Last synced {new Date(snap.savedAt).toLocaleString()}. Status may have changed since.
      </p>
      {snap.recaps && snap.recaps.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="font-medium">Where you left off</h2>
          {snap.recaps.map((r) => (
            <article
              key={r.workspaceName + r.createdAt}
              className="rounded-lg border border-zinc-200 bg-white p-3 text-sm"
            >
              <p className="font-medium">{r.workspaceName}</p>
              <p>{r.summary}</p>
              {r.nextSteps.length > 0 && (
                <ul className="mt-1 list-disc pl-5 text-zinc-700">
                  {r.nextSteps.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              )}
            </article>
          ))}
        </section>
      )}
      {snap.workspaces && snap.workspaces.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="font-medium">Your workspaces</h2>
          <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white text-sm">
            {snap.workspaces.map((w) => (
              <li key={w.id} className="flex justify-between p-3">
                <span>
                  {w.name} <span className="text-zinc-500">· {w.template}</span>
                </span>
                <span className="text-zinc-500">{w.status}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
