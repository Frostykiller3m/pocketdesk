"use client";

import { useCallback, useEffect, useState } from "react";

interface Approval {
  id: string;
  clientName: string;
  workspaceId: string;
  kind: "run_command" | "restore_snapshot";
  detail: string;
  reasons: string[];
  expiresAt: string;
}

/** AI apps asking to do something risky. Hidden when there's nothing pending. */
export function Approvals() {
  const [items, setItems] = useState<Approval[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await fetch("/api/approvals", { cache: "no-store" });
    if (r.ok) setItems(((await r.json()) as { approvals: Approval[] }).approvals);
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  async function decide(id: string, approve: boolean) {
    setError(null);
    const r = await fetch(`/api/approvals/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ approve }),
    });
    if (!r.ok)
      setError(((await r.json().catch(() => ({}))) as { message?: string }).message ?? "Failed");
    await load();
  }

  if (items.length === 0) return null;
  return (
    <section
      id="approvals"
      className="flex flex-col gap-2 rounded-lg border-2 border-amber-300 bg-amber-50 p-4 text-sm"
    >
      <p className="font-medium">AI apps waiting for you</p>
      {items.map((a) => (
        <article key={a.id} className="flex flex-col gap-2 rounded-md bg-white p-3">
          <p>
            <b>{a.clientName}</b> wants to {a.kind === "run_command" ? "run" : "restore snapshot"}{" "}
            in <b>{a.workspaceId}</b>:
          </p>
          <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-zinc-900 p-2 text-xs text-zinc-100">
            {a.detail}
          </pre>
          <p className="text-xs text-amber-900">Flagged because: {a.reasons.join("; ")}</p>
          <div className="flex gap-2">
            <button
              onClick={() => void decide(a.id, true)}
              className="rounded-md bg-zinc-900 px-3 py-1.5 text-white"
            >
              Allow once
            </button>
            <button
              onClick={() => void decide(a.id, false)}
              className="rounded-md border border-zinc-300 px-3 py-1.5"
            >
              Deny
            </button>
          </div>
        </article>
      ))}
      {error && <p className="text-red-700">{error}</p>}
    </section>
  );
}
