/* eslint-disable no-console -- CLI test script */
// PWA checks against a running production build (`next start`).
// Usage: BASE_URL=http://localhost:3000 DATABASE_URL=... node test/pwa-check.mjs
// Checks: installable (Chromium's own installability check), manifest contents, the worker caches
// only the app shell, /api is never cached, and offline navigations show the offline page.
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failed++;
};

// Full Chromium in new-headless mode: the headless shell always denies notifications.
// A persistent profile, because Chromium won't call an incognito context installable.
const profile = mkdtempSync(join(tmpdir(), "pd-pwa-"));
const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium" });
const page = await ctx.newPage();

const manifest = await (await fetch(`${BASE}/manifest.webmanifest`)).json();
check("manifest: standalone", manifest.display === "standalone");
const sizes = manifest.icons.map((i) => `${i.sizes}/${i.purpose}`);
for (const s of ["192x192/any", "512x512/any", "192x192/maskable", "512x512/maskable"])
  check(`manifest: icon ${s}`, sizes.includes(s));
check("manifest: shortcuts", manifest.shortcuts?.length === 2);
check("manifest: share target -> /new?repo=", manifest.share_target?.params?.url === "repo");

// Only signed-in pages register the worker. Check a signed-out page first: with a session,
// /login redirects to the dashboard, which registers it.
await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
check(
  "signed-out pages don't register a worker",
  (await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)) ===
    0,
);

// Then seed a user + session and open the dashboard.
const require = createRequire(import.meta.url);
const { default: postgres } = await import(
  require.resolve("postgres", { paths: [new URL("../apps/web", import.meta.url).pathname] })
);
const sql = postgres(process.env.DATABASE_URL, { max: 1 });
const uid = `u-pwa-${Date.now()}`;
const token = `pwa-${Math.random().toString(36).slice(2)}${Date.now()}`;
await sql`insert into "user" (id, email) values (${uid}, ${`${uid}@example.com`})`;
await sql`insert into session ("sessionToken", "userId", expires) values (${token}, ${uid}, now() + interval '1 hour')`;
await ctx.addCookies([
  {
    name: "authjs.session-token",
    value: token,
    domain: new URL(BASE).hostname,
    path: "/",
    httpOnly: true,
  },
]);
await page.goto(`${BASE}/dashboard`);
await page.evaluate(() => navigator.serviceWorker.ready);
await page.goto(`${BASE}/offline`);
check("worker controls the page", await page.evaluate(() => !!navigator.serviceWorker.controller));

const cdp = await ctx.newCDPSession(page);
const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
check(
  "chromium says installable",
  installabilityErrors.length === 0,
  JSON.stringify(installabilityErrors),
);

await page.evaluate(() => fetch("/api/health").then((r) => r.text()));
await page.goto(`${BASE}/login`).catch(() => undefined);
const keys = await page.evaluate(async () => {
  const out = [];
  for (const name of await caches.keys())
    for (const req of await (await caches.open(name)).keys()) out.push(new URL(req.url).pathname);
  return out;
});
const allowed = (p) =>
  p === "/offline" ||
  p === "/manifest.webmanifest" ||
  p.startsWith("/icons/") ||
  p.startsWith("/_next/static/");
check(
  "cache holds only the app shell",
  keys.length > 0 && keys.every(allowed),
  JSON.stringify(keys.filter((k) => !allowed(k))),
);
check(
  "cache never holds /api or pages",
  !keys.some((k) => k.startsWith("/api") || k === "/login" || k === "/dashboard"),
);

// Offline snapshot: what the dashboard saves to IndexedDB is shown by the offline page.
await page.goto(`${BASE}/offline`);
await page.evaluate(
  () =>
    new Promise((resolve, reject) => {
      const req = indexedDB.open("pocketdesk", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("snapshot");
      req.onsuccess = () => {
        const tx = req.result.transaction("snapshot", "readwrite");
        tx.objectStore("snapshot").put(
          {
            workspaces: [
              {
                id: "w1",
                name: "stats-hw",
                template: "python-ds",
                status: "running",
                lastUsedAt: null,
              },
            ],
            recaps: [
              {
                workspaceName: "stats-hw",
                createdAt: new Date().toISOString(),
                summary: "Fixed the regression plot.",
                nextSteps: ["Push the branch"],
              },
            ],
            savedAt: new Date().toISOString(),
          },
          "v1",
        );
        tx.oncomplete = () => {
          req.result.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    }),
);

// Push: deliver a push to the worker and check it shows a notification.
await ctx.grantPermissions(["notifications"], { origin: BASE });
const { registrations } = await new Promise((resolve) => {
  cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => e.registrations.length && resolve(e));
  void cdp.send("ServiceWorker.enable");
});
await cdp.send("ServiceWorker.deliverPushMessage", {
  origin: new URL(BASE).origin,
  registrationId: registrations[0].registrationId,
  data: JSON.stringify({
    title: "stats-hw is ready",
    body: "Setup finished.",
    url: "/dashboard",
    tag: "build-w1",
  }),
});
await page.waitForTimeout(500);
const shown = await page.evaluate(async () =>
  (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => n.title),
);
check("push shows a notification", shown.includes("stats-hw is ready"), JSON.stringify(shown));

await ctx.setOffline(true);
await page.goto(`${BASE}/dashboard`).catch(() => undefined);
check(
  "offline navigation shows the offline page",
  (await page.textContent("h1").catch(() => "")) === "You're offline",
);
await page
  .waitForSelector("text=Fixed the regression plot.", { timeout: 5000 })
  .catch(() => undefined);
const body = (await page.textContent("body")) ?? "";
check(
  "offline page shows cached recaps and workspaces",
  body.includes("Fixed the regression plot.") && body.includes("python-ds"),
);
await ctx.setOffline(false);

await ctx.close();
await sql`delete from "user" where id = ${uid}`;
await sql.end();
rmSync(profile, { recursive: true, force: true });
console.log(failed ? `${failed} check(s) failed` : "all PWA checks passed");
process.exit(failed ? 1 : 0);
