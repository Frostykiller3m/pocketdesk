"use client";

import { useCallback, useEffect, useState } from "react";
import { saveSnapshot } from "@/lib/offline/snapshot";
import type { WorkspaceView } from "@/lib/workspaces/service";
import type { TemplateInfo } from "@/lib/workspaces/worker-client";
import { BurnDialog, CertificateList, type CertificateView } from "./burn";
import { Approvals } from "./approvals";
import { ConnectedApps } from "./connections";
import { PushSettings } from "./push";
import { Recaps } from "./recaps";
import { Secrets } from "./secrets";
import { SetupPanel } from "./setup-panel";
import { TourPanel } from "./tour";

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
  const [burning, setBurning] = useState<WorkspaceView | "everything" | null>(null);
  const [fullPasses, setFullPasses] = useState(0);
  const [certs, setCerts] = useState<CertificateView[]>([]);
  const [lastCert, setLastCert] = useState<CertificateView | null>(null);
  const [logFor, setLogFor] = useState<string | null>(null);
  const [tourFor, setTourFor] = useState<string | null>(null);

  const loadCerts = useCallback(async () => {
    const d = await api<{ certificates: CertificateView[] }>("GET", "/api/certificates");
    setCerts(d.certificates);
  }, []);

  const refresh = useCallback(async () => {
    const data = await api<{ workspaces: WorkspaceView[] }>("GET", "/api/workspaces");
    setItems(data.workspaces);
    void saveSnapshot({
      workspaces: data.workspaces.map(({ id, name, template, status, lastUsedAt }) => ({
        id,
        name,
        template,
        status,
        lastUsedAt,
      })),
    });
  }, []);

  useEffect(() => {
    refresh().catch((e: Error) => setError(e.message));
    loadCerts().catch(() => undefined);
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

  // PWA shortcut "Resume last" lands here with ?resume=<id>: start it if needed, then open it.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("resume");
    if (!id) return;
    window.history.replaceState(null, "", "/dashboard");
    void (async () => {
      try {
        const { workspaces } = await api<{ workspaces: WorkspaceView[] }>("GET", "/api/workspaces");
        const w = workspaces.find((x) => x.id === id);
        if (!w) return;
        if (w.status !== "running") await api("POST", `/api/workspaces/${id}/start`);
        window.location.href = `/api/workspaces/${id}/open`;
      } catch (e) {
        setError((e as Error).message);
      }
    })();
  }, []);

  async function act(id: string, fn: () => Promise<unknown>) {
    setError(null);
    setPending((p) => ({ ...p, [id]: true }));
    try {
      await fn();
    } catch (e) {
      // A network blip (or Chrome's ERR_NETWORK_CHANGED when Docker adds a bridge on this same
      // machine) loses the response, not the action: the refresh below shows the real state.
      if (!(e instanceof TypeError)) setError((e as Error).message);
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

      <Approvals />
      <Recaps />
      <PushSettings />
      <ConnectedApps />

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

      <a href="/new" className="-mt-3 self-start text-sm underline">
        Or create one from a GitHub repo (Claude proposes the setup)
      </a>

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
                {w.hasConfig && (
                  <button
                    onClick={() => setLogFor(logFor === w.id ? null : w.id)}
                    className="rounded-md px-3 py-1.5 text-sm hover:bg-zinc-100"
                  >
                    {w.setupStatus === "failed"
                      ? "Setup failed"
                      : w.setupStatus === "running"
                        ? "Setting up…"
                        : "Setup log"}
                  </button>
                )}
                {w.repoUrl && (
                  <button
                    onClick={() => setTourFor(tourFor === w.id ? null : w.id)}
                    className="rounded-md px-3 py-1.5 text-sm hover:bg-zinc-100"
                  >
                    About
                  </button>
                )}
                {logFor === w.id && <SetupPanel id={w.id} onChanged={() => void refresh()} />}
                {tourFor === w.id && <TourPanel id={w.id} onClose={() => setTourFor(null)} />}
                <button
                  disabled={busy}
                  onClick={() => setBurning(w)}
                  className="rounded-md px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  Burn
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-zinc-500">
        Workspaces stop after 30 minutes without use, and after 8 hours at most.
      </p>

      {lastCert && (
        <p role="status" className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-900">
          Burned. {lastCert.body.note}{" "}
          <a className="underline" href={`/api/certificates/${lastCert.id}`}>
            Download the wipe certificate
          </a>
          .
        </p>
      )}

      <Secrets />

      <CertificateList items={certs} />

      <section className="rounded-lg border border-red-200 bg-red-50/50 p-4">
        <h2 className="text-sm font-semibold text-red-900">Danger zone</h2>
        <p className="mt-1 text-sm text-red-900/80">
          Burn everything stops all your workspaces, destroys your home folder and its encryption
          key, and deletes every workspace. Nobody, including the server owner, can recover it
          afterwards.
        </p>
        <button
          onClick={() => setBurning("everything")}
          className="mt-3 rounded-md bg-red-700 px-3 py-1.5 text-sm text-white hover:bg-red-800"
        >
          Burn everything…
        </button>
      </section>

      {burning && (
        <BurnDialog
          title={burning === "everything" ? "Burn everything" : `Burn "${burning.name}"`}
          phrase={burning === "everything" ? "burn everything" : burning.name}
          description={
            burning === "everything" ? (
              <p>
                All workspaces, your home folder and its key will be destroyed. This can't be
                undone.
              </p>
            ) : (
              <p>
                The workspace and its session scratch are destroyed. Your home folder is shared by
                all your workspaces and stays; use Burn everything to destroy it.
              </p>
            )
          }
          onClose={() => setBurning(null)}
          onConfirm={async () => {
            const target = burning;
            try {
              const res =
                target === "everything"
                  ? await api<{ certificate: CertificateView }>("POST", "/api/burn-everything", {
                      confirm: "burn everything",
                      fullPasses,
                    })
                  : await api<{ certificate: CertificateView }>(
                      "POST",
                      `/api/workspaces/${target.id}/burn`,
                      {
                        confirm: target.name,
                      },
                    );
              setLastCert(res.certificate);
              setBurning(null);
            } catch (e) {
              setError((e as Error).message);
              setBurning(null);
            } finally {
              await Promise.all([refresh(), loadCerts()]).catch(() => undefined);
            }
          }}
        >
          {burning === "everything" && (
            <label className="mt-3 flex flex-col gap-1 text-sm">
              <span>Extra overwriting</span>
              <select
                value={fullPasses}
                onChange={(e) => setFullPasses(Number(e.target.value))}
                className="rounded-md border border-zinc-300 px-3 py-2"
              >
                <option value={0}>
                  None: destroying the keys is enough (recommended, instant)
                </option>
                <option value={1}>1 random pass over the whole file (slow)</option>
                <option value={3}>3 random passes (slowest)</option>
              </select>
            </label>
          )}
        </BurnDialog>
      )}
    </div>
  );
}
