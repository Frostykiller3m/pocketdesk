/* eslint-disable no-console -- CLI test script */
// QR sign-in end to end in real browsers: a "lab computer" context shows the code, a "phone"
// context (signed in) approves it, and the lab computer must be in within 3 s with a Lab session.
// Usage: BASE_URL=http://localhost:3000 DATABASE_URL=... node test/e2e-qr.mjs
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { default: postgres } = await import(
  require.resolve("postgres", { paths: [new URL("../apps/web", import.meta.url).pathname] })
);

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const sql = postgres(process.env.DATABASE_URL, { max: 1 });
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failed++;
};

const uid = `u-qr-${randomBytes(4).toString("hex")}`;
const phoneToken = randomBytes(16).toString("hex");
await sql`insert into "user" (id, email) values (${uid}, ${`${uid}@example.com`})`;
await sql`insert into session ("sessionToken", "userId", expires) values (${phoneToken}, ${uid}, now() + interval '1 hour')`;

const browser = await chromium.launch();
const lab = await browser.newContext({
  userAgent:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
});
const phone = await browser.newContext();
const host = new URL(BASE).hostname;
await phone.addCookies([
  { name: "authjs.session-token", value: phoneToken, domain: host, path: "/", httpOnly: true },
]);

try {
  const labPage = await lab.newPage();
  await labPage.goto(`${BASE}/login/qr`);
  const code = (
    await labPage.locator('[data-testid="qr-code"]').textContent({ timeout: 10_000 })
  )?.trim();
  check("lab computer shows a code", /^[2-9A-Z]{4}-[2-9A-Z]{4}$/.test(code ?? ""), code);
  check(
    "lab computer shows a QR",
    (await labPage.locator('[aria-label="Sign-in QR code"] svg').count()) === 1,
  );

  const phonePage = await phone.newPage();
  await phonePage.goto(`${BASE}/qr/approve?code=${encodeURIComponent(code)}`);
  const prompt = await phonePage.locator("text=Sign in as").textContent({ timeout: 10_000 });
  check(
    "phone shows device + account",
    prompt.includes("Chrome on Windows") && prompt.includes(uid),
    prompt,
  );

  const t0 = Date.now();
  await phonePage.click("button:has-text('Approve')");
  await labPage.waitForURL(`${BASE}/dashboard`, { timeout: 10_000 });
  const ms = Date.now() - t0;
  check(`lab computer signed in within 3 s (${ms} ms)`, ms < 3000);
  check(
    "lab dashboard is the approver's",
    ((await labPage.locator("text=Signed in as").textContent({ timeout: 10_000 })) ?? "").includes(
      uid,
    ),
  );
  const labCookie = (await lab.cookies()).find(
    (c) => c.name === "pd-lab" || c.name === "__Host-pd-lab",
  );
  check("lab cookie is session-only", labCookie?.expires === -1, JSON.stringify(labCookie));
  check("lab cookie is HttpOnly", labCookie?.httpOnly === true);
  const [row] = await sql`select lab from session where "sessionToken" = ${labCookie?.value ?? ""}`;
  check("server session is flagged lab", row?.lab === true);
  check(
    "lab session can't scan-approve others",
    !(await labPage.content()).includes("Scan to sign in on another computer"),
  );

  // Lab mode on the lab computer.
  check("lab UI flag set on <html>", (await labPage.getAttribute("html", "data-lab")) === "1");
  const pushRes = await labPage.evaluate(
    async () =>
      (
        await fetch("/api/push", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ subscription: {}, personal: true }),
        })
      ).status,
  );
  check("push subscribe refused in Lab mode", pushRes === 400 || pushRes === 409, String(pushRes));
  check(
    "no service worker in Lab mode",
    (await labPage.evaluate(
      async () => (await navigator.serviceWorker.getRegistrations()).length,
    )) === 0,
  );

  // Pretend something got stored, then sign out and check the browser is clean.
  await labPage.evaluate(async () => {
    await (await caches.open("leftover")).put("/leftover", new Response("x"));
    await new Promise((resolve) => {
      const r = indexedDB.open("leftover-db", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("s");
      r.onsuccess = () => {
        r.result.close();
        resolve();
      };
    });
    localStorage.setItem("k", "v");
  });
  await labPage.click("button:has-text('Sign out and wipe this browser')");
  await labPage.waitForURL(`${BASE}/bye`, { timeout: 10_000 });
  const left = await labPage.evaluate(async () => ({
    caches: await caches.keys(),
    dbs: (await indexedDB.databases()).map((d) => d.name),
    sw: (await navigator.serviceWorker.getRegistrations()).length,
    ls: localStorage.length,
  }));
  check("logout: Cache Storage empty", left.caches.length === 0, JSON.stringify(left.caches));
  check("logout: IndexedDB empty", left.dbs.length === 0, JSON.stringify(left.dbs));
  check("logout: no service worker", left.sw === 0);
  check("logout: localStorage empty", left.ls === 0);
  check(
    "logout: no cookies left",
    (await lab.cookies()).length === 0,
    JSON.stringify(await lab.cookies()),
  );
  const [gone] =
    await sql`select count(*)::int as n from session where "sessionToken" = ${labCookie?.value ?? ""}`;
  check("logout: server session revoked", gone.n === 0);
  const [phoneStill] =
    await sql`select count(*)::int as n from session where "sessionToken" = ${phoneToken}`;
  check("logout: the phone stays signed in", phoneStill.n === 1);

  // Second round: deny.
  const lab2 = await browser.newContext();
  const p2 = await lab2.newPage();
  await p2.goto(`${BASE}/login/qr`);
  const code2 = (
    await p2.locator('[data-testid="qr-code"]').textContent({ timeout: 10_000 })
  )?.trim();
  await phonePage.goto(`${BASE}/qr/approve?code=${encodeURIComponent(code2)}`);
  await phonePage.click("button:has-text('Deny')");
  await p2.locator("text=Sign-in was denied on the phone.").waitFor({ timeout: 5000 });
  check("denied on phone -> lab computer says so", true);
  check(
    "denied -> no session",
    (await lab2.cookies()).every((c) => c.name !== "pd-lab" && c.name !== "__Host-pd-lab"),
  );

  // Approving an already-used code fails.
  await phonePage.goto(`${BASE}/qr/approve?code=${encodeURIComponent(code)}`);
  const used = await phonePage.locator("p[role=alert]").textContent({ timeout: 5000 });
  check("used code can't be approved again", /already used|expired/.test(used ?? ""), used);

  // Cross-site POSTs are refused.
  const cross = await fetch(`${BASE}/api/qr`, {
    method: "POST",
    headers: { "sec-fetch-site": "cross-site" },
  });
  check("cross-site create refused", cross.status === 403);
  await lab2.close();
} finally {
  await browser.close();
  await sql`delete from "user" where id = ${uid}`;
  await sql.end();
}
console.log(failed ? `${failed} check(s) failed` : "all QR checks passed");
process.exit(failed ? 1 : 0);
