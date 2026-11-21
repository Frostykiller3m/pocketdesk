"use client";

import { useCallback, useEffect, useState } from "react";

interface Connection {
  id: string;
  clientName: string;
  redirectHost: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
}

/** AI apps connected over MCP, with revoke and a kill switch. */
export function ConnectedApps() {
  const [items, setItems] = useState<Connection[] | null>(null);
  const load = useCallback(async () => {
    const r = await fetch("/api/connections", { cache: "no-store" });
    if (r.ok) setItems(((await r.json()) as { connections: Connection[] }).connections);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function revoke(id?: string) {
    if (!id && !window.confirm("Disconnect every AI app now?")) return;
    await fetch(id ? `/api/connections/${id}` : "/api/connections", { method: "DELETE" });
    await load();
  }

  return (
    <section className="flex flex-col gap-2 rounded-lg border border-zinc-200 bg-white p-4 text-sm">
      <div className="flex items-center justify-between">
        <p className="font-medium">Connected AI apps</p>
        {items && items.length > 0 && (
          <button
            onClick={() => void revoke()}
            className="rounded-md bg-red-700 px-3 py-1 text-xs text-white"
          >
            Kill all agent access
          </button>
        )}
      </div>
      {items === null ? null : items.length === 0 ? (
        <p className="text-zinc-600">
          None. Connect Claude, Cursor or VS Code to <code>/mcp</code>; see the MCP guide in the
          docs.
        </p>
      ) : (
        <ul className="divide-y divide-zinc-100">
          {items.map((c) => (
            <li key={c.id} className="flex items-center justify-between py-2">
              <span>
                <b>{c.clientName}</b> <span className="text-zinc-500">({c.redirectHost})</span>
                <br />
                <span className="text-xs text-zinc-500">
                  {c.scopes.includes("workspaces:act") ? "Read and act" : "Read only"} · last used{" "}
                  {c.lastUsedAt ? new Date(c.lastUsedAt).toLocaleString() : "never"}
                </span>
              </span>
              <button onClick={() => void revoke(c.id)} className="text-xs underline">
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
