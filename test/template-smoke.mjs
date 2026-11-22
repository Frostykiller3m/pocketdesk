/* eslint-disable no-console -- CLI test script */
// Starts each template exactly the way the worker does (read-only root, uid 1000, no caps,
// tmpfs /tmp) and checks: the UI answers within 20 s (image already built = "cold start from
// cache"), the root filesystem is read-only, and the home folder is writable.
// Usage: pnpm --filter @pocketdesk/worker build && node test/template-smoke.mjs [template...]
//   (builds pocketdesk/<template>:latest first unless SKIP_BUILD=1)
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const workerDir = new URL("../apps/worker/", import.meta.url).pathname;
const load = (p) => import(new URL(`../apps/worker/dist/${p}`, import.meta.url).href);
const { default: Docker } = await import(require.resolve("dockerode", { paths: [workerDir] }));
const { DockerRuntime } = await load("workspaces/runtime.js");
const { WorkspaceService } = await load("workspaces/service.js");
const { VolumeHomeStore } = await load("storage/home-store.js");
const { loadTemplates } = await load("workspaces/templates.js");
const { names } = await load("workspaces/spec.js");

const root = process.env.TEMPLATES_DIR ?? new URL("../templates/", import.meta.url).pathname;
const templates = await loadTemplates(root);
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(root);
const docker = new Docker();
const rt = new DockerRuntime(docker);
const svc = new WorkspaceService(rt, new VolumeHomeStore((n, o) => rt.ensureVolume(n, o)), {
  stopTimeoutS: 2,
});
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failed++;
};
const sh = async (id, cmd) => {
  const r = await rt.execCapture(id, ["/bin/sh", "-c", cmd], { maxBytes: 4096, timeoutS: 10 });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
};

for (const name of wanted) {
  const t = templates.get(name);
  if (!t) continue;
  if (process.env.SKIP_BUILD !== "1") {
    console.log(`== building ${name}`);
    execFileSync("docker", ["build", "-q", "-t", `pocketdesk/${name}:latest`, `${root}${name}`], {
      stdio: "inherit",
    });
  }
  const id = `smoke-${name}`.slice(0, 40);
  const owner = `smoke-owner-${name}`.slice(0, 60);
  console.log(`== ${name}`);
  const t0 = Date.now();
  try {
    await svc.start({ workspaceId: id, ownerId: owner, template: t });
    const info = await docker.getContainer(names.container(id)).inspect();
    const ip = Object.values(info.NetworkSettings.Networks)[0].IPAddress;
    let up = false;
    while (Date.now() - t0 < 20_000 && !up) {
      // Cancel the body: an unread body on a socket the server then closes (KasmVNC does) trips
      // an internal assertion in Node 22's undici and kills the process.
      up = await fetch(`http://${ip}:${t.uiPort}/`, { signal: AbortSignal.timeout(1000) }).then(
        async (r) => {
          await r.body?.cancel().catch(() => undefined);
          return r.status < 500;
        },
        () => false,
      );
      if (!up) await new Promise((r) => setTimeout(r, 300));
    }
    const ms = Date.now() - t0;
    check(`${name}: UI on :${t.uiPort} within 20 s (${ms} ms)`, up);
    check(`${name}: runs as uid 1000`, (await sh(id, "id -u")).out.trim() === "1000");
    check(`${name}: root filesystem is read-only`, (await sh(id, "touch /usr/pd-test")).code !== 0);
    check(
      `${name}: home is writable`,
      (await sh(id, "touch ~/pd-test && rm ~/pd-test")).code === 0,
    );
    check(`${name}: /tmp is writable (tmpfs)`, (await sh(id, "touch /tmp/pd-test")).code === 0);
    if (!up)
      console.log(
        (
          await docker
            .getContainer(names.container(id))
            .logs({ stdout: true, stderr: true, tail: 40 })
        ).toString(),
      );
  } catch (err) {
    check(`${name}: starts`, false, String(err));
  } finally {
    await svc.stop(id).catch(() => undefined);
    await docker
      .getVolume(names.homeVolume(owner))
      .remove()
      .catch(() => undefined);
  }
}
console.log(failed ? `${failed} check(s) failed` : "all template checks passed");
process.exit(failed ? 1 : 0);
