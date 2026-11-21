"use client";

import { useCallback, useEffect, useState } from "react";

interface SecretInfo {
  name: string;
  updatedAt: string;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? `Request failed (${res.status})`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Vault UI: add/replace/delete secrets. Values are write-only from the browser's point of view. */
export function Secrets() {
  const [items, setItems] = useState<SecretInfo[]>([]);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setItems((await call<{ secrets: SecretInfo[] }>("GET", "/api/secrets")).secrets);
  }, []);
  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await call("PUT", "/api/secrets", { name, value });
      setName("");
      setValue("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-zinc-200 bg-white p-4">
      <div>
        <h2 className="text-sm font-semibold">Secrets</h2>
        <p className="mt-1 text-sm text-zinc-600">
          API keys and tokens, encrypted on the server. They're available in every workspace as
          environment variables (and files in /run/pocketdesk/secrets), kept in memory only. Changes
          apply the next time a workspace starts.
        </p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      {items.length > 0 && (
        <ul className="divide-y divide-zinc-100 text-sm">
          {items.map((s) => (
            <li key={s.name} className="flex items-center gap-3 py-2">
              <code className="font-medium">{s.name}</code>
              <span className="text-zinc-400">••••••••</span>
              <span className="text-xs text-zinc-500">
                updated {new Date(s.updatedAt).toLocaleDateString()}
              </span>
              <button
                onClick={() =>
                  void call("DELETE", `/api/secrets/${s.name}`)
                    .then(load)
                    .catch((e: Error) => setError(e.message))
                }
                className="ml-auto text-sm text-red-700 hover:underline"
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={save} className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value.toUpperCase())}
            placeholder="GH_TOKEN"
            pattern="[A-Z_][A-Z0-9_]{0,63}"
            required
            className="rounded-md border border-zinc-300 px-3 py-2 font-mono"
          />
        </label>
        <label className="flex flex-1 flex-col gap-1 text-sm">
          <span className="font-medium">Value</span>
          <input
            type="password"
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            required
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <button
          disabled={busy}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm text-white hover:bg-zinc-700 disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save secret"}
        </button>
      </form>
    </section>
  );
}
