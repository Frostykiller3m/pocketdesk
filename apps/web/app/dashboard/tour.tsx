"use client";

import { useEffect, useState } from "react";

/** Claude's 5-line tour of a repo workspace. Loads on open; generated once, then cached. */
export function TourPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const [lines, setLines] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch(`/api/workspaces/${id}/tour`, { cache: "no-store" })
      .then(async (r) => {
        const d = (await r.json()) as { lines?: string[]; message?: string };
        if (!r.ok) throw new Error(d.message ?? "Couldn't load the tour");
        setLines(d.lines ?? []);
      })
      .catch((e: Error) => setError(e.message));
  }, [id]);
  return (
    <div className="mt-2 w-full rounded-md border border-zinc-200 bg-zinc-50 p-3 text-sm">
      <div className="flex items-center justify-between">
        <p className="font-medium">About this repo</p>
        <button onClick={onClose} className="text-xs underline">
          Hide
        </button>
      </div>
      {error ? (
        <p className="mt-1 text-red-700">{error}</p>
      ) : lines === null ? (
        <p className="mt-1 text-zinc-500">Claude is reading the repo…</p>
      ) : (
        <ol className="mt-1 list-decimal pl-5">
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
