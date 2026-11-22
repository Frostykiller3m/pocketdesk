/* eslint-disable no-console -- CLI test script */
// The browser half of test/e2e-journey.sh (run that; it starts everything this needs).
import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL ?? "https://pocketdesk.localhost";
const HOST = new URL(BASE).hostname;
const SHOTS = "test-results/journey";
mkdirSync(SHOTS, { recursive: true });

let failed = 0;
let n = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failed++;
};
const shot = (page, name) =>
  page.screenshot({
    path: `${SHOTS}/${String(++n).padStart(2, "0")}-${name}.png`,
    fullPage: !process.env.RECORD_DIR,
  });

const browser = await chromium.launch({
  headless: process.env.HEADED !== "1",
  slowMo: Number(process.env.SLOWMO ?? 0),
});
const opts = { ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } };
// RECORD_DIR=<dir>: also record videos of the lab PC and the phone, plus step timestamps
// (marks.json), for the demo video (docs/demo/make-video.sh).
const REC = process.env.RECORD_DIR;
const lab = await browser.newContext({
  ...opts,
  ...(REC ? { recordVideo: { dir: `${REC}/raw`, size: { width: 1280, height: 900 } } } : {}),
});
const phone = await browser.newContext({
  ...opts,
  viewport: { width: 390, height: 844 },
  isMobile: true,
  ...(REC ? { recordVideo: { dir: `${REC}/raw`, size: { width: 390, height: 844 } } } : {}),
});
const marks = [];
let T0 = Date.now();
const mark = (name, phase) => marks.push({ name, phase, t: (Date.now() - T0) / 1000 });
await phone.addCookies([
  {
    name: "__Secure-authjs.session-token",
    value: "sess-journey-phone",
    domain: HOST,
    path: "/",
    secure: true,
    httpOnly: true,
  },
]);
const step = async (name, fn) => {
  const t0 = Date.now();
  mark(name, "start");
  try {
    await fn();
    if (REC) await new Promise((r) => setTimeout(r, 1500)); // a settled frame to end the scene on
    mark(name, "end");
    check(`${name} (${Date.now() - t0} ms)`, true);
  } catch (err) {
    check(name, false, String(err).split("\n")[0]);
    throw err;
  }
};

const pc = await lab.newPage();
T0 = Date.now(); // both recordings start about now
// Any request the browser gives up on is a bug worth seeing (navigations aside).
pc.on("requestfailed", (r) => {
  if (r.failure()?.errorText !== "net::ERR_ABORTED")
    console.log(`  (request failed: ${r.method()} ${r.url()} ${r.failure()?.errorText})`);
});
pc.on(
  "console",
  (m) => m.type() === "error" && console.log(`  (console: ${m.text().slice(0, 200)})`),
);
const mobile = await phone.newPage();
let wsId = "";
const row = () => pc.locator("li", { hasText: "demo-app" }).first();

try {
  await step("lab PC shows a QR code", async () => {
    await pc.goto(`${BASE}/login/qr`);
    await pc.locator('[aria-label="Sign-in QR code"] svg').waitFor();
    await shot(pc, "qr");
  });
  await step("phone approves, lab PC is signed in (Lab mode)", async () => {
    const code = (await pc.locator('[data-testid="qr-code"]').textContent()).trim();
    await mobile.goto(`${BASE}/qr/approve?code=${encodeURIComponent(code)}`);
    await shot(mobile, "phone-approve");
    await mobile.click("button:has-text('Approve')");
    await pc.waitForURL(`${BASE}/dashboard`, { timeout: 10_000 });
    await pc.locator("text=in Lab mode").waitFor();
    await shot(pc, "dashboard-lab");
  });
  await step("Claude proposes a setup for a GitHub repo", async () => {
    await pc.goto(`${BASE}/new`);
    await pc.fill(
      'input[placeholder="https://github.com/owner/repo"]',
      "https://github.com/me/demo-app",
    );
    await pc.click("button:has-text('Propose setup')");
    await pc
      .locator("button:has-text('Approve and create workspace')")
      .waitFor({ timeout: 30_000 });
    const body = await pc.textContent("body");
    if (
      !body.includes("libpq-dev") &&
      !(await pc.locator('input[value*="libpq-dev"], textarea').count())
    )
      throw new Error("proposal doesn't show the packages");
    await shot(pc, "proposal");
  });
  await step("approve -> workspace created", async () => {
    await pc.click("button:has-text('Approve and create workspace')");
    await pc.waitForURL(`${BASE}/dashboard`, { timeout: 15_000 });
    await row().waitFor();
  });
  await step("start: image build + repo setup finish", async () => {
    await row().locator("button:has-text('Start')").click();
    await row().locator("a:has-text('Open')").waitFor({ timeout: 60_000 });
    wsId = (await row().locator("a:has-text('Open')").getAttribute("href")).split("/")[3];
    await row().locator("button:has-text('Setup log')").waitFor({ timeout: 60_000 });
    const ok = execSync(`docker exec pd-ws-${wsId} /bin/sh -c 'cat /home/pocketdesk/*/SETUP_OK'`)
      .toString()
      .trim();
    if (ok !== "setup-ran") throw new Error(`setup marker: ${ok}`);
    const pkgs = execSync(
      `docker exec pd-ws-${wsId} /bin/cat /var/lib/fake-apt/installed`,
    ).toString();
    if (!pkgs.includes("libpq-dev"))
      throw new Error("approved package wasn't installed in the image");
    await shot(pc, "running");
  });
  await step("open the workspace (through Caddy, workspace origin)", async () => {
    const ip = execSync(
      `docker inspect -f '{{(index .NetworkSettings.Networks "pd-net-${wsId}").IPAddress}}' pd-ws-${wsId}`,
    )
      .toString()
      .trim();
    execSync(`echo "${ip} pd-ws-${wsId} # pocketdesk-journey" | sudo tee -a /etc/hosts >/dev/null`);
    await new Promise((r) => setTimeout(r, 6000)); // Caddy re-reads /etc/hosts every 5 s
    const [ws] = REC
      ? [null]
      : await Promise.all([
          lab.waitForEvent("page"),
          row()
            .locator("a:has-text('Open')")
            .click({ modifiers: ["Shift"] }),
        ]).catch(async () => [null]);
    const page = ws ?? pc;
    if (!ws) await pc.goto(`${BASE}/api/workspaces/${wsId}/open`);
    await page.locator("text=workspace ui").waitFor({ timeout: 15_000 });
    mark("workspace ui", "shown");
    if (REC) await page.waitForTimeout(1200);
    if (!page.url().startsWith(`https://ws.${HOST}/ws/${wsId}/`))
      throw new Error(`landed on ${page.url()}`);
    await shot(page, "workspace");
    if (ws) await ws.close();
    else await pc.goto(`${BASE}/dashboard`);
  });
  await step("repo tour (About)", async () => {
    await row().locator("button:has-text('About')").click();
    await pc.locator("text=demo-app is a tiny Node web server.").waitFor({ timeout: 20_000 });
    await shot(pc, "tour");
  });
  await step("stop", async () => {
    await row().locator("button:has-text('Stop')").click();
    await row().locator("button:has-text('Start')").waitFor({ timeout: 30_000 });
  });
  await step("recap appears", async () => {
    for (let i = 0; i < 20; i++) {
      await pc.reload();
      if (await pc.locator("text=You set up demo-app from GitHub").count()) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
    await pc.locator("text=You set up demo-app from GitHub").waitFor({ timeout: 2000 });
    await shot(pc, "recap");
  });
  await step("burn the workspace -> signed certificate", async () => {
    await row().locator("button:has-text('Burn')").click();
    await pc.fill('[role="dialog"] input', "demo-app");
    await pc.click('[role="dialog"] button:has-text("Burn")');
    await pc.locator("text=Burned.").waitFor({ timeout: 30_000 });
    await shot(pc, "burned");
    if (await pc.locator("li", { hasText: "demo-app" }).locator("button:has-text('Start')").count())
      throw new Error("workspace still listed");
  });
  await step("no error banner on the dashboard", async () => {
    if (await pc.locator('[role="alert"]').filter({ hasText: /\S/ }).count())
      throw new Error(await pc.locator('[role="alert"]').first().textContent());
  });
  await step("Lab-mode sign-out wipes the browser", async () => {
    await pc.click("button:has-text('Sign out and wipe this browser')");
    await pc.waitForURL(`${BASE}/bye`, { timeout: 15_000 });
    const left = await pc.evaluate(async () => ({
      caches: (await caches.keys()).length,
      dbs: (await indexedDB.databases()).length,
      sw: (await navigator.serviceWorker.getRegistrations()).length,
    }));
    if (left.caches || left.dbs || left.sw) throw new Error(JSON.stringify(left));
    if ((await lab.cookies()).length)
      throw new Error(`cookies left: ${(await lab.cookies()).map((c) => c.name)}`);
    await shot(pc, "signed-out");
  });
} catch {
  await shot(pc, "failure").catch(() => undefined);
} finally {
  const labVideo = await pc.video()?.path();
  const phoneVideo = await mobile.video()?.path();
  await lab.close();
  await phone.close();
  await browser.close();
  if (REC) {
    const { copyFileSync, writeFileSync } = await import("node:fs");
    if (labVideo) copyFileSync(labVideo, `${REC}/lab.webm`);
    if (phoneVideo) copyFileSync(phoneVideo, `${REC}/phone.webm`);
    writeFileSync(`${REC}/marks.json`, JSON.stringify(marks, null, 2));
    console.log(`recordings + marks in ${REC}/`);
  }
}
console.log(failed ? `${failed} step(s) failed` : `journey passed; screenshots in ${SHOTS}/`);
process.exit(failed ? 1 : 0);
