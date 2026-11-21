"use client";

import { useEffect, useRef, useState } from "react";

/** Only our own approve links are followed; anything else in a QR is ignored. */
function approveTarget(text: string, origin: string): string | null {
  try {
    const u = new URL(text);
    const ours = origin ? new URL(origin).origin : window.location.origin;
    if (u.origin !== ours || u.pathname !== "/qr/approve" || !u.searchParams.get("r")) return null;
    return `/qr/approve?r=${encodeURIComponent(u.searchParams.get("r")!)}`;
  } catch {
    return null;
  }
}

type Detector = { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> };

export function Scanner({ origin }: { origin: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    let stop = () => {};
    let cancelled = false;
    const found = (text: string) => {
      const to = approveTarget(text, origin);
      if (to) {
        stop();
        window.location.href = to;
      } else setHint("That QR code isn't a Pocketdesk sign-in code.");
    };
    void (async () => {
      try {
        const BD = (
          window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }
        ).BarcodeDetector;
        if (BD) {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: "environment" },
          });
          if (cancelled) return stream.getTracks().forEach((t) => t.stop());
          stop = () => stream.getTracks().forEach((t) => t.stop());
          video.current!.srcObject = stream;
          await video.current!.play();
          const det = new BD({ formats: ["qr_code"] });
          const loop = async () => {
            if (cancelled) return;
            const codes = await det.detect(video.current!).catch(() => []);
            if (codes[0]) found(codes[0].rawValue);
            setTimeout(() => void loop(), 250);
          };
          void loop();
        } else {
          // iOS Safari has no BarcodeDetector: zxing, loaded only when needed.
          const { BrowserQRCodeReader } = await import("@zxing/browser");
          const controls = await new BrowserQRCodeReader().decodeFromVideoDevice(
            undefined,
            video.current!,
            (res) => {
              if (res) found(res.getText());
            },
          );
          stop = () => controls.stop();
          if (cancelled) stop();
        }
      } catch (e) {
        setError(
          (e as Error).name === "NotAllowedError"
            ? "Camera access was blocked. Type the code instead."
            : "Couldn't start the camera. Type the code instead.",
        );
      }
    })();
    return () => {
      cancelled = true;
      stop();
    };
  }, [origin]);

  return (
    <div className="flex flex-col gap-4">
      {!error && (
        <video
          ref={video}
          muted
          playsInline
          className="aspect-square w-full rounded-lg bg-black object-cover"
        />
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      {hint && <p className="text-sm text-amber-800">{hint}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          window.location.href = `/qr/approve?code=${encodeURIComponent(code)}`;
        }}
        className="flex gap-2"
      >
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="ABCD-EFGH"
          maxLength={9}
          autoCapitalize="characters"
          className="flex-1 rounded-md border border-zinc-300 px-3 py-2 font-mono uppercase"
        />
        <button className="rounded-md bg-zinc-900 px-3 py-2 text-sm text-white">Continue</button>
      </form>
    </div>
  );
}
