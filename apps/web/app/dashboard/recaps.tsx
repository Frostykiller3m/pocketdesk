"use client";

import { useEffect, useState } from "react";
import { saveSnapshot } from "@/lib/offline/snapshot";

interface RecapView {
  workspaceId: string;
  workspaceName: string;
  createdAt: string;
  summary: string;
  stillRunning: string[];
  nextSteps: string[];
}

/** "Where you left off" cards, plus the on/off switch for recaps. */
export function Recaps() {
  const [items, setItems] = useState<RecapView[]>([]);
  const [enabled, setEnabled] = useState<boolean | null>(null);

  const load = async () => {
    const [r, s] = await Promise.all([
      fetch("/api/recaps", { cache: "no-store" }),
      fetch("/api/settings", { cache: "no-store" }),
    ]);
    if (r.ok) {
      const list = ((await r.json()) as { recaps: RecapView[] }).recaps;
      setItems(list);
      void saveSnapshot({
        recaps: list.map(({ workspaceName, createdAt, summary, nextSteps }) => ({
          workspaceName,
          createdAt,
          summary,
          nextSteps,
        })),
      });
    }
    if (s.ok) setEnabled(((await s.json()) as { recapEnabled: boolean }).recapEnabled);
  };
  useEffect(() => {
    void load();
  }, []);

  async function toggle(on: boolean) {
    setEnabled(on);
    await fetch("/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recapEnabled: on }),
    });
    await load();
  }

  return (
    <section className="flex flex-col gap-2">
      {items.map((r) => (
        <article
          key={r.workspaceId}
          className="rounded-lg border border-sky-200 bg-sky-50 p-4 text-sm"
        >
          <p className="font-semibold">
            Where you left off in {r.workspaceName}{" "}
            <span className="font-normal text-zinc-500">
              · {new Date(r.createdAt).toLocaleString()}
            </span>
          </p>
          <p className="mt-1 whitespace-pre-line">{r.summary}</p>
          {r.stillRunning.length > 0 && (
            <p className="mt-2 text-zinc-600">Was running: {r.stillRunning.join(", ")}</p>
          )}
          {r.nextSteps.length > 0 && (
            <ul className="mt-2 list-disc pl-5">
              {r.nextSteps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          )}
        </article>
      ))}
      {enabled !== null && (
        <label className="flex items-center gap-2 text-xs text-zinc-600">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => void toggle(e.target.checked)}
          />
          Session recaps: when a workspace stops, Claude summarises what you were doing (secrets are
          removed first).
        </label>
      )}
    </section>
  );
}
