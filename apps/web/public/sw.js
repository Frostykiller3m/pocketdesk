/* Pocketdesk service worker. Hand-written on purpose: the policy is small and must be auditable.
 *
 * - Precache only the app shell: /offline, its static chunks, icons, manifest. Fetched without
 *   cookies, so nothing user-specific is ever cached.
 * - /_next/static/* and /icons/*: cache-first (content-hashed, public).
 * - Page navigations: network-only; if the network is down, show the cached /offline page.
 * - Everything else (/api/*, anything with cookies): not touched -> straight to the network.
 * - The workspace origin is a different origin, so this worker never sees it.
 */
const VERSION = "pd-shell-v1";
const SHELL = ["/offline", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION);
      for (const url of SHELL) {
        const res = await fetch(url, { credentials: "omit", cache: "no-store" });
        if (res.ok) await cache.put(url, res.clone());
        if (url === "/offline" && res.ok) {
          const html = await res.text();
          const assets = [...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+)"/g)].map(
            (m) => m[1],
          );
          await Promise.all(
            [...new Set(assets)].map(async (a) => {
              const r = await fetch(a, { credentials: "omit" });
              if (r.ok) await cache.put(a, r);
            }),
          );
        }
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== VERSION) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(VERSION);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok && res.type === "basic") await cache.put(req, res.clone());
        return res;
      })(),
    );
    return;
  }

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(async () => (await caches.match("/offline")) ?? Response.error()),
    );
  }
  // anything else: default network handling, never cached
});

self.addEventListener("message", (event) => {
  // Lab-mode logout asks the worker to drop every cache before it unregisters.
  if (event.data === "pd:clear") {
    event.waitUntil(
      (async () => {
        for (const key of await caches.keys()) await caches.delete(key);
      })(),
    );
  }
});

// ---- Web Push (personal devices only; the payload never carries secrets) ----
self.addEventListener("push", (event) => {
  let msg = { title: "Pocketdesk", body: "", url: "/dashboard", tag: "pocketdesk" };
  try {
    msg = { ...msg, ...event.data.json() };
  } catch {
    /* keep the default */
  }
  event.waitUntil(
    self.registration.showNotification(msg.title, {
      body: msg.body,
      tag: msg.tag,
      icon: "/icons/icon-192.png",
      badge: "/icons/maskable-192.png",
      data: { url: msg.url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = (event.notification.data && event.notification.data.url) || "/dashboard";
  // Only ever open our own pages.
  const url = new URL(raw, self.location.origin);
  const target = url.origin === self.location.origin ? url.href : "/dashboard";
  event.waitUntil(
    (async () => {
      for (const c of await self.clients.matchAll({ type: "window" })) {
        if (new URL(c.url).origin === self.location.origin && "focus" in c) {
          await c.navigate(target).catch(() => undefined);
          return c.focus();
        }
      }
      return self.clients.openWindow(target);
    })(),
  );
});
