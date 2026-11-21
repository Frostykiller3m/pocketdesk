"use client";

import { useCallback, useEffect, useState } from "react";
import type { WorkspaceView } from "@/lib/workspaces/service";
import type { TemplateInfo } from "@/lib/workspaces/worker-client";

const BUSY = new Set(["starting", "stopping", "creating", "burning"]);

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (res.status === 401) {
    window.location.href = "/login";
    throw new Error("Signed out");
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(data.message ?? `Request failed (${res.status})`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

const statusStyle: Record<string, string> = {
  running: "bg-emerald-100 text-emerald-900",
  stopped: "bg-zinc-100 text-zinc-700",
  starting: "bg-amber-100 text-amber-900",
  stopping: "bg-amber-100 text-amber-900",
  error: "bg-red-100 text-red-900",
};

function ago(iso: string | null): string {
  if (!iso) return "never";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function Dashboard() {
  const [items, setItems] = useState<WorkspaceView[] | null>(null);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [template, setTemplate] = useState("");

  const refresh = useCallback(async () => {
    const data = await api<{ workspaces: WorkspaceView[] }>("GET", "/api/workspaces");
    setItems(data.workspaces);
  }, []);

  useEffect(() => {
    refresh().catch((e: Error) => setError(e.message));
    api<{ templates: TemplateInfo[] }>("GET", "/api/templates")
      .then((d) => {
        setTemplates(d.templates);
        setTemplate((t) => t || d.templates[0]?.name || "");
      })
      .catch(() => setError("Could not load templates. Is the worker running?"));
  }, [refresh]);

  // Poll fast while something is changing, slowly otherwise.
  const anyBusy = (items ?? []).some((w) => BUSY.has(w.status)) || Object.keys(pending).length > 0;
  useEffect(() => {
    const id = setInterval(() => void refresh().catch(() => undefined), anyBusy ? 3000 : 10000);
    return () => clearInterval(id);
  }, [anyBusy, refresh]);

  async function act(id: string, fn: () => Promise<unknown>) {
    setError(null);
    setPending((p) => ({ ...p, [id]: true }));
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(({ [id]: _, ...rest }) => rest);
      await refresh().catch(() => undefined);
    }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    await act("__create", async () => {
      await api("POST", "/api/workspaces", { name, template });
      setName("");
    });
  }

  return (
    <div className="flex flex-col gap-6">
      {error && (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-900">
          {error}
        </p>
      )}

      <form
        onSubmit={create}
        className="flex flex-wrap items-end gap-2 rounded-lg border border-zinc-200 bg-white p-4"
      >
        <label className="flex flex-1 flex-col gap-1 text-sm">
          <span className="font-medium">New workspace</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={40}
            placeholder="e.g. stats-assignment"
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Template</span>
          <select
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            className="rounded-md border border-zinc-300 px-3 py-2"
          >
            {templates.map((t) => (
              <option key={t.name} value={t.name}>
                {t.title}
              </option>
            ))}
          </select>
        </label>
        <button
          disabled={!name || !template || pending.__create}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm text-white hover:bg-zinc-700 disabled:opacity-50"
        >
          {pending.__create ? "Creating…" : "Create"}
        </button>
      </form>

      {items === null ? (
        <p className="text-sm text-zinc-500">Loading…</p>
      ) : items.length === 0 ? (
        <section className="rounded-lg border border-dashed border-zinc-300 p-8 text-center text-zinc-500">
          No workspaces yet. Create one above.
        </section>
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((w) => {
            const busy = pending[w.id] || BUSY.has(w.status);
            return (
              <li
                key={w.id}
                className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-200 bg-white p-4"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{w.name}</span>
                    <span
                      className={`rounded px-2 py-0.5 text-xs ${statusStyle[w.status] ?? "bg-zinc-100"}`}
                    >
                      {w.status}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-500">
                    {templates.find((t) => t.name === w.template)?.title ?? w.template} · last used{" "}
                    {ago(w.lastUsedAt)}
                    {w.lastError ? ` · ${w.lastError}` : ""}
                  </p>
                </div>
                {w.status === "running" ? (
                  <>
                    <a
                      href={`/api/workspaces/${w.id}/open`}
                      target="_blank"
                      rel="noopener"
                      className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white hover:bg-zinc-700"
                    >
                      Open
                    </a>
                    <button
                      disabled={busy}
                      onClick={() => act(w.id, () => api("POST", `/api/workspaces/${w.id}/stop`))}
                      className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-50"
                    >
                      Stop
                    </button>
                  </>
                ) : (
                  <button
                    disabled={busy}
                    onClick={() => act(w.id, () => api("POST", `/api/workspaces/${w.id}/start`))}
                    className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white hover:bg-zinc-700 disabled:opacity-50"
                  >
                    {busy ? "Working…" : "Start"}
                  </button>
                )}
                <button
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Delete "${w.name}"? Its files are kept until Burn arrives in M2.`,
                      )
                    ) {
                      void act(w.id, () => api("DELETE", `/api/workspaces/${w.id}`));
                    }
                  }}
                  className="rounded-md px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  Delete
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-zinc-500">
        Workspaces stop after 30 minutes without use, and after 8 hours at most.
      </p>
    </div>
  );
}
