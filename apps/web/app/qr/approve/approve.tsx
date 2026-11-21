"use client";

import { useEffect, useState } from "react";

interface Req {
  device: { browser: string; os: string; ip: string | null };
  createdAt: string;
  status: string;
  code: string;
}

export function Approve({ r, code, email }: { r?: string; code?: string; email: string }) {
  const [req, setReq] = useState<Req | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<"approved" | "denied" | null>(null);
  const [busy, setBusy] = useState(false);
  const q = r ? `r=${encodeURIComponent(r)}` : `code=${encodeURIComponent(code ?? "")}`;

  useEffect(() => {
    fetch(`/api/qr/lookup?${q}`, { cache: "no-store" })
      .then(async (res) => {
        const d = (await res.json()) as Req & { message?: string };
        if (!res.ok) throw new Error(d.message ?? "Couldn't find that request");
        setReq(d);
      })
      .catch((e: Error) => setError(e.message));
  }, [q]);

  async function decide(approve: boolean) {
    setBusy(true);
    const res = await fetch("/api/qr/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(r ? { r, approve } : { code, approve }),
    });
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    setBusy(false);
    if (!res.ok) setError(d.message ?? "Failed");
    else setDone(approve ? "approved" : "denied");
  }

  if (error)
    return (
      <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-900">
        {error}
      </p>
    );
  if (done)
    return (
      <p role="status" className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-900">
        {done === "approved"
          ? "Approved. The computer is signing in now."
          : "Denied. Nothing was signed in."}
      </p>
    );
  if (!req) return <p className="text-sm text-zinc-500">Loading…</p>;
  if (req.status !== "pending")
    return (
      <p role="alert" className="text-sm">
        This code is {req.status === "expired" ? "expired" : "already used"}. Get a new one on the
        computer.
      </p>
    );
  const at = new Date(req.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-zinc-200 bg-white p-4">
      <p>
        Sign in as <b>{email}</b> on{" "}
        <b>
          {req.device.browser} on {req.device.os}
        </b>
        {req.device.ip ? ` (${req.device.ip})` : ""}, requested at {at}?
      </p>
      <p className="text-sm text-zinc-600">
        Check that the computer in front of you shows code{" "}
        <span className="font-mono font-semibold">{req.code}</span>. Only approve if you are
        standing at that computer: someone could send you their code to get into your account.
      </p>
      <div className="flex gap-2">
        <button
          disabled={busy}
          onClick={() => void decide(true)}
          className="rounded-md bg-zinc-900 px-4 py-2 text-white disabled:opacity-50"
        >
          Approve
        </button>
        <button
          disabled={busy}
          onClick={() => void decide(false)}
          className="rounded-md border border-zinc-300 px-4 py-2 disabled:opacity-50"
        >
          Deny
        </button>
      </div>
    </div>
  );
}
