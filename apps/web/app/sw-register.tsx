"use client";

import { useEffect } from "react";
import { isLab } from "@/lib/offline/snapshot";

/**
 * Production only. In Lab mode: no service worker (unregister any), no install prompt.
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (isLab()) {
      const block = (e: Event) => e.preventDefault();
      window.addEventListener("beforeinstallprompt", block);
      void navigator.serviceWorker
        ?.getRegistrations()
        .then((rs) => rs.forEach((r) => void r.unregister()));
      return () => window.removeEventListener("beforeinstallprompt", block);
    }
    if (!("serviceWorker" in navigator) || process.env.NODE_ENV !== "production") return;
    void navigator.serviceWorker.register("/sw.js", { scope: "/" });
  }, []);
  return null;
}
