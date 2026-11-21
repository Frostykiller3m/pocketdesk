"use client";

import { useEffect } from "react";

/** Registers the service worker in production, except on Lab-mode sessions (no install, no cache). */
export function ServiceWorkerRegister({ lab }: { lab: boolean }) {
  useEffect(() => {
    if (!("serviceWorker" in navigator) || process.env.NODE_ENV !== "production") return;
    if (lab) {
      void navigator.serviceWorker
        .getRegistrations()
        .then((rs) => rs.forEach((r) => void r.unregister()));
      return;
    }
    void navigator.serviceWorker.register("/sw.js", { scope: "/" });
  }, [lab]);
  return null;
}
