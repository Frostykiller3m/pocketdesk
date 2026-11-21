"use client";

import QRCode from "qrcode";
import { useCallback, useEffect, useRef, useState } from "react";

type Phase = "loading" | "waiting" | "approved" | "denied" | "expired" | "error";

export function QrLogin() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [svg, setSvg] = useState("");
  const [code, setCode] = useState("");
  const [left, setLeft] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const es = useRef<EventSource | null>(null);

  const start = useCallback(async () => {
    es.current?.close();
    setPhase("loading");
    setError(null);
    try {
      const r = await fetch("/api/qr", { method: "POST", cache: "no-store" });
      const d = (await r.json()) as {
        id: string;
        code: string;
        expiresAt: string;
        approveUrl: string;
        message?: string;
      };
      if (!r.ok) throw new Error(d.message ?? "Couldn't create a code");
      setSvg(
        await QRCode.toString(d.approveUrl, { type: "svg", margin: 1, errorCorrectionLevel: "M" }),
      );
      setCode(d.code);
      const expires = Date.parse(d.expiresAt);
      setLeft(Math.max(0, Math.round((expires - Date.now()) / 1000)));
      setPhase("waiting");
      const src = new EventSource(`/api/qr/${encodeURIComponent(d.id)}/events`);
      es.current = src;
      src.addEventListener("status", (ev) => {
        const s = (ev as MessageEvent<string>).data;
        if (s === "approved") {
          src.close();
          setPhase("approved");
          void fetch(`/api/qr/${encodeURIComponent(d.id)}/claim`, {
            method: "POST",
            cache: "no-store",
          })
            .then(async (c) => {
              const body = (await c.json()) as { redirect?: string; message?: string };
              if (!c.ok) throw new Error(body.message ?? "Sign-in failed");
              window.location.replace(body.redirect ?? "/dashboard");
            })
            .catch((e: Error) => {
              setError(e.message);
              setPhase("error");
            });
        } else if (s === "denied" || s === "expired" || s === "consumed") {
          src.close();
          setPhase(s === "denied" ? "denied" : "expired");
        }
      });
      src.onerror = () => {
        if (Date.now() >= expires) {
          src.close();
          setPhase("expired");
        }
      };
    } catch (e) {
      setError((e as Error).message);
      setPhase("error");
    }
  }, []);

  useEffect(() => {
    void start();
    return () => es.current?.close();
  }, [start]);

  useEffect(() => {
    if (phase !== "waiting") return;
    const t = setInterval(
      () =>
        setLeft((s) => {
          if (s <= 1) setPhase("expired");
          return Math.max(0, s - 1);
        }),
      1000,
    );
    return () => clearInterval(t);
  }, [phase]);

  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-zinc-200 bg-white p-6">
      {phase === "waiting" && (
        <>
          <div
            aria-label="Sign-in QR code"
            className="w-64 [&>svg]:h-auto [&>svg]:w-full"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
          <p className="text-sm text-zinc-600">
            Or enter this code on your phone:{" "}
            <span className="font-mono text-lg font-semibold tracking-wider" data-testid="qr-code">
              {code}
            </span>
          </p>
          <p className="text-xs text-zinc-500">
            Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
          </p>
        </>
      )}
      {phase === "loading" && <p className="text-sm text-zinc-500">Creating a code…</p>}
      {phase === "approved" && <p className="text-sm">Approved. Signing you in…</p>}
      {(phase === "denied" || phase === "expired" || phase === "error") && (
        <>
          <p className="text-sm" role="alert">
            {phase === "denied"
              ? "Sign-in was denied on the phone."
              : phase === "expired"
                ? "The code expired."
                : error}
          </p>
          <button
            onClick={() => void start()}
            className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white"
          >
            Get a new code
          </button>
        </>
      )}
    </div>
  );
}
