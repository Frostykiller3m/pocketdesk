"use client";

import { useEffect, useState } from "react";

interface Config {
  template: string;
  aptPackages: string[];
  setupCommands: string[];
  ports: number[];
  startCommand?: string;
  envVarsNeeded: string[];
  notes: string;
}
interface Fix {
  current: Config;
  config: Config;
  checks: { command: string; flags: { message: string }[] }[];
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const data = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new Error(data.message ?? `Request failed (${res.status})`);
  return data;
}

function Diff({ label, before, after }: { label: string; before: string[]; after: string[] }) {
  if (before.join("\n") === after.join("\n")) return null;
  return (
    <div className="text-xs">
      <p className="font-medium">{label}</p>
      <pre className="mt-1 overflow-x-auto rounded bg-zinc-50 p-2">
        {before.filter((l) => !after.includes(l)).map((l) => `- ${l}\n`)}
        {after.filter((l) => !before.includes(l)).map((l) => `+ ${l}\n`)}
      </pre>
    </div>
  );
}

/** Live setup log for a repo workspace, with "Ask Claude to fix" after a failure. */
export function SetupPanel({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [status, setStatus] = useState<string | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [fix, setFix] = useState<Fix | null>(null);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const d = await call<{ status: string | null; lines: string[] }>(
          "GET",
          `/api/workspaces/${id}/setup`,
        );
        if (stop) return;
        setStatus(d.status);
        setLines(d.lines);
        if (d.status === "running") setTimeout(() => void tick(), 2000);
        else onChanged();
      } catch (e) {
        setError((e as Error).message);
      }
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [id]);

  const flagged = (fix?.checks ?? []).filter((c) => c.flags.length > 0);

  return (
    <div className="mt-2 w-full rounded-md border border-zinc-200 bg-zinc-950 p-3 text-xs text-zinc-100">
      <p className="mb-2 text-zinc-400">Setup: {status ?? "not started"}</p>
      <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap">{lines.join("\n") || "…"}</pre>
      {error && <p className="mt-2 text-red-300">{error}</p>}
      {status === "failed" && !fix && (
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              setFix(await call<Fix>("POST", `/api/workspaces/${id}/fix`));
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
          className="mt-3 rounded bg-white px-3 py-1.5 text-zinc-900 disabled:opacity-50"
        >
          {busy ? "Asking Claude…" : "Ask Claude to fix it"}
        </button>
      )}
      {fix && (
        <div className="mt-3 flex flex-col gap-2 rounded bg-white p-3 text-zinc-900">
          {fix.config.notes && <p>{fix.config.notes}</p>}
          <Diff
            label="System packages"
            before={fix.current.aptPackages}
            after={fix.config.aptPackages}
          />
          <Diff
            label="Setup commands"
            before={fix.current.setupCommands}
            after={fix.config.setupCommands}
          />
          {flagged.length > 0 && (
            <label className="flex items-center gap-2 text-red-800">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              {flagged.length} risky command(s): {flagged.map((c) => c.command).join("; ")}. I
              reviewed them.
            </label>
          )}
          <button
            disabled={busy || (flagged.length > 0 && !ack)}
            onClick={async () => {
              setBusy(true);
              try {
                await call("PUT", `/api/workspaces/${id}/config`, {
                  config: fix.config,
                  acknowledgeFlags: ack,
                });
                setFix(null);
                setStatus(null);
                setLines(["Fix approved. Start the workspace again to run setup with it."]);
                onChanged();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
            className="self-start rounded bg-zinc-900 px-3 py-1.5 text-white disabled:opacity-50"
          >
            Approve fix
          </button>
        </div>
      )}
    </div>
  );
}
