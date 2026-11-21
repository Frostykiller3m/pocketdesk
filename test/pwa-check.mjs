// PWA checks against a running production build (`next start`).
// Usage: BASE_URL=http://localhost:3000 node test/pwa-check.mjs
// Checks: installable (Chromium's own installability check), manifest contents, the worker caches
// only the app shell, /api is never cached, and offline navigations show the offline page.
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failed++;
};

const browser = await chromium.launch();
const ctx = await browser.newContext();
const page = await ctx.newPage();

const manifest = await (await fetch(`${BASE}/manifest.webmanifest`)).json();
check("manifest: standalone", manifest.display === "standalone");
const sizes = manifest.icons.map((i) => `${i.sizes}/${i.purpose}`);
for (const s of ["192x192/any", "512x512/any", "192x192/maskable", "512x512/maskable"])
  check(`manifest: icon ${s}`, sizes.includes(s));
check("manifest: shortcuts", manifest.shortcuts?.length === 2);
check("manifest: share target -> /new?repo=", manifest.share_target?.params?.url === "repo");

await page.goto(`${BASE}/offline`);
await page.evaluate(() => navigator.serviceWorker.ready);
await page.reload();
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

await ctx.setOffline(true);
await page.goto(`${BASE}/dashboard`).catch(() => undefined);
check(
  "offline navigation shows the offline page",
  (await page.textContent("h1").catch(() => "")) === "You're offline",
);
await ctx.setOffline(false);

await browser.close();
console.log(failed ? `${failed} check(s) failed` : "all PWA checks passed");
process.exit(failed ? 1 : 0);
