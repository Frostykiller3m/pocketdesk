"use client";

import { useState } from "react";

interface Flag {
  rule: string;
  message: string;
}
interface Proposal {
  repo: {
    url: string;
    owner: string;
    name: string;
    ref: string;
    sha: string;
    filesRead: string[];
    skipped: { path: string; reason: string }[];
  };
  config: {
    template: string;
    aptPackages: string[];
    setupCommands: string[];
    ports: number[];
    startCommand?: string;
    envVarsNeeded: string[];
    notes: string;
  };
  checks: { command: string; flags: Flag[] }[];
}

const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new Error(data.message ?? `Request failed (${res.status})`);
  return data;
}

export function NewFromRepo({ initialUrl }: { initialUrl: string }) {
  const [url, setUrl] = useState(initialUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [p, setP] = useState<Proposal | null>(null);
  const [name, setName] = useState("");
  const [template, setTemplate] = useState("");
  const [apt, setApt] = useState("");
  const [setup, setSetup] = useState("");
  const [ports, setPorts] = useState("");
  const [start, setStart] = useState("");
  const [ack, setAck] = useState(false);

  async function propose(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setP(null);
    try {
      const r = await post<Proposal>("/api/repo/propose", { url });
      setP(r);
      setName(r.repo.name.slice(0, 40));
      setTemplate(r.config.template);
      setApt(r.config.aptPackages.join("\n"));
      setSetup(r.config.setupCommands.join("\n"));
      setPorts(r.config.ports.join(", "));
      setStart(r.config.startCommand ?? "");
      setAck(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Flags are shown for the ORIGINAL proposal; the server re-checks whatever is finally submitted.
  const flagged = (p?.checks ?? []).filter((c) => c.flags.length > 0);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!p) return;
    setBusy(true);
    setError(null);
    try {
      await post("/api/workspaces", {
        name,
        template,
        repo: {
          url: p.repo.url,
          sha: p.repo.sha,
          acknowledgeFlags: ack,
          config: {
            ...p.config,
            template,
            aptPackages: lines(apt),
            setupCommands: lines(setup),
            ports: ports
              .split(/[\s,]+/)
              .filter(Boolean)
              .map(Number),
            startCommand: start.trim() || undefined,
          },
        },
      });
      window.location.href = "/dashboard";
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={propose} className="flex gap-2">
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://github.com/owner/repo"
          required
          className="flex-1 rounded-md border border-zinc-300 px-3 py-2"
        />
        <button
          disabled={busy}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm text-white disabled:opacity-50"
        >
          {busy && !p ? "Reading repo…" : "Propose setup"}
        </button>
      </form>
      {error && (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-900">
          {error}
        </p>
      )}

      {p && (
        <form
          onSubmit={create}
          className="flex flex-col gap-4 rounded-lg border border-zinc-200 bg-white p-4"
        >
          <p className="text-sm text-zinc-600">
            Claude read {p.repo.filesRead.length} file(s) from{" "}
            <code>
              {p.repo.owner}/{p.repo.name}@{p.repo.sha.slice(0, 7)}
            </code>
            . Nothing has run yet: review and edit, then create.
          </p>
          {p.config.notes && <p className="rounded-md bg-zinc-50 p-3 text-sm">{p.config.notes}</p>}

          {flagged.length > 0 && (
            <div
              role="alert"
              className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900"
            >
              <p className="font-semibold">{flagged.length} command(s) look risky:</p>
              <ul className="mt-2 list-disc pl-5">
                {flagged.map((c) => (
                  <li key={c.command}>
                    <code className="break-all">{c.command}</code>:{" "}
                    {c.flags.map((f) => f.message).join("; ")}
                  </li>
                ))}
              </ul>
              <label className="mt-2 flex items-center gap-2">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                I've reviewed these and want to keep them
              </label>
            </div>
          )}

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Workspace name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={40}
              required
              className="rounded-md border border-zinc-300 px-3 py-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Template</span>
            <input
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
              required
              className="rounded-md border border-zinc-300 px-3 py-2 font-mono"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">
              System packages (one per line, installed when the image is built)
            </span>
            <textarea
              value={apt}
              onChange={(e) => setApt(e.target.value)}
              rows={3}
              className="rounded-md border border-zinc-300 px-3 py-2 font-mono text-xs"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">
              Setup commands (one per line, run as you in the project folder)
            </span>
            <textarea
              value={setup}
              onChange={(e) => setSetup(e.target.value)}
              rows={5}
              className="rounded-md border border-zinc-300 px-3 py-2 font-mono text-xs"
            />
          </label>
          <div className="flex gap-3">
            <label className="flex flex-1 flex-col gap-1 text-sm">
              <span className="font-medium">Start command</span>
              <input
                value={start}
                onChange={(e) => setStart(e.target.value)}
                className="rounded-md border border-zinc-300 px-3 py-2 font-mono text-xs"
              />
            </label>
            <label className="flex w-40 flex-col gap-1 text-sm">
              <span className="font-medium">Ports</span>
              <input
                value={ports}
                onChange={(e) => setPorts(e.target.value)}
                placeholder="3000, 8000"
                className="rounded-md border border-zinc-300 px-3 py-2"
              />
            </label>
          </div>
          {p.config.envVarsNeeded.length > 0 && (
            <p className="text-sm text-zinc-600">
              This project needs: <code>{p.config.envVarsNeeded.join(", ")}</code>. Add them as
              secrets on the dashboard.
            </p>
          )}
          <button
            disabled={busy || (flagged.length > 0 && !ack)}
            className="self-start rounded-md bg-zinc-900 px-4 py-2 text-sm text-white disabled:opacity-50"
          >
            {busy ? "Creating…" : "Approve and create workspace"}
          </button>
        </form>
      )}
    </div>
  );
}
