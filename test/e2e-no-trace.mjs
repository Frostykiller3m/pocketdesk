/* eslint-disable no-console -- CLI test script */
// No-trace audit, automated: a real Chromium profile on disk (the "lab computer") signs in with
// a QR code (Lab mode), uses the dashboard, signs out; the browser closes; then
// evals/no-trace/no-trace.sh scans the profile files for anything from this Pocketdesk host.
// Usage: BASE_URL=http://localhost:3000 DATABASE_URL=... node test/e2e-no-trace.mjs
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { default: postgres } = await import(
  require.resolve("postgres", { paths: [new URL("../apps/web", import.meta.url).pathname] })
);

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const HOST = new URL(BASE).host;
const sql = postgres(process.env.DATABASE_URL, { max: 1 });
const uid = `u-nt-${randomBytes(4).toString("hex")}`;
const phoneToken = randomBytes(16).toString("hex");
await sql`insert into "user" (id, email) values (${uid}, ${`${uid}@example.com`})`;
await sql`insert into session ("sessionToken", "userId", expires) values (${phoneToken}, ${uid}, now() + interval '1 hour')`;

const SECRET_NAME = `CANARY_${randomBytes(4).toString("hex").toUpperCase()}`;
const SECRET_VALUE = `canary-value-${randomBytes(8).toString("hex")}`;
const EMAIL = `${uid}@example.com`;
const profile = mkdtempSync(join(tmpdir(), "pd-labpc-"));
let code = 1;
try {
  // Full Chromium (not the headless shell), persistent profile: same storage code as a desktop.
  const lab = await chromium.launchPersistentContext(profile, { channel: "chromium" });
  const pc = lab.pages()[0] ?? (await lab.newPage());
  const browser = await chromium.launch();
  const phone = await browser.newContext();
  await phone.addCookies([
    {
      name: "authjs.session-token",
      value: phoneToken,
      domain: new URL(BASE).hostname,
      path: "/",
      httpOnly: true,
    },
  ]);

  await pc.goto(`${BASE}/login/qr`);
  const qr = (await pc.locator('[data-testid="qr-code"]').textContent({ timeout: 10_000 })).trim();
  const mobile = await phone.newPage();
  await mobile.goto(`${BASE}/qr/approve?code=${encodeURIComponent(qr)}`);
  await mobile.click("button:has-text('Approve')");
  await pc.waitForURL(`${BASE}/dashboard`, { timeout: 10_000 });
  await pc.locator("text=in Lab mode").waitFor();
  // Use the app a bit so there's something to leave behind: save a secret, visit pages.
  await pc.fill('input[placeholder="GH_TOKEN"]', SECRET_NAME);
  await pc.fill('input[type="password"]', SECRET_VALUE);
  await pc.click("button:has-text('Save secret')");
  await pc.locator(`text=${SECRET_NAME}`).last().waitFor({ timeout: 10_000 });
  await pc.goto(`${BASE}/new`);
  await pc.goto(`${BASE}/dashboard`);
  await pc.waitForTimeout(1500);
  await pc.click("button:has-text('Sign out and wipe this browser')");
  await pc.waitForURL(`${BASE}/bye`, { timeout: 15_000 });
  // The student walks away: the browser is closed (flushes everything to disk).
  await lab.close();
  await browser.close();

  console.log(`== scanning the lab profile for "${HOST}"`);
  try {
    console.log(
      execFileSync("evals/no-trace/no-trace.sh", [HOST, profile], {
        encoding: "utf8",
        env: { ...process.env, NT_CANARIES: [EMAIL, SECRET_NAME, SECRET_VALUE].join(",") },
      }),
    );
    code = 0;
  } catch (e) {
    console.log(e.stdout);
    code = 1;
  }
} finally {
  await sql`delete from "user" where id = ${uid}`;
  await sql.end();
  if (!process.env.KEEP_PROFILE) rmSync(profile, { recursive: true, force: true });
  else console.log(`profile kept at ${profile}`);
}
console.log(
  code ? "FAIL: data left on the lab computer" : "PASS: nothing left on the lab computer",
);
process.exit(code);
