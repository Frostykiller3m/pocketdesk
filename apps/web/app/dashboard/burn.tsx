"use client";

import { useEffect, useState } from "react";

const UNDO_SECONDS = 10;

export interface CertificateView {
  id: string;
  kind: "workspace" | "everything";
  createdAt: string;
  sha256: string;
  body: {
    note?: string;
    home?: { method?: string } | null;
    target?: { workspaces?: { name: string }[] };
  };
}

/**
 * Two-step destructive confirmation: type the exact phrase, then a visible countdown that can
 * still be cancelled. Only when it reaches zero is `onConfirm` called.
 */
export function BurnDialog(props: {
  title: string;
  description: React.ReactNode;
  phrase: string;
  children?: React.ReactNode;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [countdown, setCountdown] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const matches = typed.trim().toLowerCase() === props.phrase.trim().toLowerCase();

  useEffect(() => {
    if (countdown === null) return;
    if (countdown === 0) {
      setBusy(true);
      void props.onConfirm().finally(() => setBusy(false));
      return;
    }
    const t = setTimeout(() => setCountdown((c) => (c === null ? null : c - 1)), 1000);
    return () => clearTimeout(t);
  }, [countdown]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="burn-title"
      className="fixed inset-0 z-10 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="w-full max-w-md rounded-lg bg-white p-5 shadow-xl">
        <h2 id="burn-title" className="text-lg font-semibold text-red-800">
          {props.title}
        </h2>
        <div className="mt-2 text-sm text-zinc-700">{props.description}</div>
        {props.children}
        <label className="mt-4 flex flex-col gap-1 text-sm">
          <span>
            Type <strong>{props.phrase}</strong> to confirm
          </span>
          <input
            autoFocus
            value={typed}
            disabled={countdown !== null}
            onChange={(e) => setTyped(e.target.value)}
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button
            onClick={() => {
              setCountdown(null);
              props.onClose();
            }}
            disabled={busy}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100"
          >
            {countdown !== null && !busy ? "Cancel" : "Close"}
          </button>
          <button
            disabled={!matches || countdown !== null}
            onClick={() => setCountdown(UNDO_SECONDS)}
            className="rounded-md bg-red-700 px-3 py-1.5 text-sm text-white hover:bg-red-800 disabled:opacity-50"
          >
            {busy ? "Burning…" : countdown !== null ? `Burning in ${countdown}s` : "Burn"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function CertificateList({ items }: { items: CertificateView[] }) {
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">Wipe certificates</h2>
      <ul className="flex flex-col gap-2">
        {items.map((c) => (
          <li
            key={c.id}
            className="flex flex-wrap items-center gap-2 rounded-md border border-zinc-200 bg-white p-3 text-sm"
          >
            <span className="font-medium">
              {c.kind === "everything" ? "Everything burned" : "Workspace burned"}
            </span>
            <span className="text-zinc-500">
              {new Date(c.createdAt).toLocaleString()} ·{" "}
              {(c.body.target?.workspaces ?? []).map((w) => w.name).join(", ") || "no workspaces"}
            </span>
            <code className="text-xs text-zinc-400">sha256 {c.sha256.slice(0, 12)}…</code>
            <a href={`/api/certificates/${c.id}`} className="ml-auto text-sm underline">
              Download
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
