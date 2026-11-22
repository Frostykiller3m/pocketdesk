/**
 * Real-Docker integration test. Runs only with DOCKER_TESTS=1 (CI job "docker", or locally).
 *   DOCKER_TESTS=1 pnpm test
 */
import { TemplateManifest } from "@pocketdesk/core";
import Docker from "dockerode";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkspaceFiles, WorkspaceShell } from "./files.js";
import { DockerRuntime } from "./runtime.js";
import { VolumeHomeStore } from "../storage/home-store.js";
import { ImageBuilder } from "./image-builder.js";
import { SetupRunner } from "./setup-runner.js";
import { WorkspaceService } from "./service.js";
import { HOME_DIR, names } from "./spec.js";

const enabled = process.env.DOCKER_TESTS === "1";
const docker = new Docker();
const WS = `itest-${Date.now().toString(36)}`;
const OWNER = `itest-owner-${Date.now().toString(36)}`;

const template = TemplateManifest.parse({
  name: "itest",
  title: "Integration test",
  description: "tiny image built from scratch",
  kind: "code",
  uiPort: 8080,
  startCommand: ["/bin/sleep", "300"],
  limits: { cpus: 0.5, memoryMb: 256, diskGb: 1 },
});

async function exec(containerId: string, cmd: string[]): Promise<string> {
  const e = await docker
    .getContainer(containerId)
    .exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true });
  const stream = await e.start({});
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve) => {
    stream.on("data", (c: Buffer) => chunks.push(c));
    stream.on("end", () => resolve());
  });
  // Strip Docker's 8-byte multiplex headers.
  const raw = Buffer.concat(chunks);
  let out = "";
  for (let i = 0; i + 8 <= raw.length;) {
    const len = raw.readUInt32BE(i + 4);
    out += raw.subarray(i + 8, i + 8 + len).toString();
    i += 8 + len;
  }
  return out.trim();
}

describe.skipIf(!enabled)("DockerRuntime (real Docker)", () => {
  const rt = new DockerRuntime(docker);
  const svc = new WorkspaceService(rt, new VolumeHomeStore((n, o) => rt.ensureVolume(n, o)), {
    imagePrefix: "pocketdesk-itest",
    stopTimeoutS: 1,
  });
  let containerId = "";

  beforeAll(() => {
    const script = fileURLToPath(new URL("../../test/build-itest-image.sh", import.meta.url));
    execFileSync(script, ["pocketdesk-itest/itest:latest"], { stdio: "inherit" });
  }, 120_000);

  afterAll(async () => {
    await svc.stop(WS).catch(() => undefined);
    await docker
      .getVolume(names.homeVolume(OWNER))
      .remove()
      .catch(() => undefined);
  });

  it("starts a hardened container", async () => {
    const res = await svc.start({ workspaceId: WS, ownerId: OWNER, template });
    containerId = res.containerId;
    const info = await docker.getContainer(containerId).inspect();

    expect(info.State.Running).toBe(true);
    expect(info.Config.User).toBe("1000:1000");
    expect(info.HostConfig.Privileged).toBe(false);
    expect(info.HostConfig.CapDrop).toEqual(["ALL"]);
    expect(info.HostConfig.SecurityOpt).toContain("no-new-privileges:true");
    expect(info.HostConfig.Memory).toBe(256 * 1024 * 1024);
    expect(info.HostConfig.NanoCpus).toBe(0.5e9);
    expect(info.HostConfig.NetworkMode).toBe(names.network(WS));
    expect(Object.keys(info.NetworkSettings.Networks)).toEqual([names.network(WS)]);
    expect(info.Mounts.map((m) => m.Destination)).toEqual(["/home/pocketdesk"]);
    const net = await docker.getNetwork(names.network(WS)).inspect();
    expect(net.Options["com.docker.network.bridge.name"]).toBe(names.bridge(WS));
    expect(info.Mounts.some((m) => String(m.Source).includes("docker.sock"))).toBe(false);
  });

  it("runs processes as uid 1000 and can write only to its home", async () => {
    expect(await exec(containerId, ["/usr/bin/id", "-u"])).toBe("1000");
    // A capability-dropped, non-root process must not be able to write system paths.
    const denied = await exec(containerId, [
      "/bin/sh",
      "-c",
      "/usr/bin/touch /etc-test 2>&1 || echo DENIED",
    ]);
    expect(denied).toContain("DENIED");
  });

  it("has a read-only root and RAM-only /tmp, so nothing reaches the container's disk layer", async () => {
    const rofs = await exec(containerId, [
      "/bin/sh",
      "-c",
      "/usr/bin/touch /bin/x 2>&1 || echo READONLY",
    ]);
    expect(rofs).toContain("READONLY");
    const mounts = await exec(containerId, ["/bin/cat", "/proc/mounts"]);
    for (const p of ["/tmp", "/var/tmp", "/run"]) {
      expect(mounts).toMatch(new RegExp(`^tmpfs ${p} tmpfs .*size=`, "m"));
    }
    await exec(containerId, [
      "/bin/sh",
      "-c",
      "echo secret > /tmp/session.txt && echo hi > /var/tmp/x",
    ]);
    expect(await exec(containerId, ["/bin/cat", "/tmp/session.txt"])).toBe("secret");
    // The container's own (disk) layer may at most contain empty tmpfs mount points; never files.
    // Docker answers "null" when the layer is untouched; dockerode may hand that back as raw bytes.
    const raw: unknown = await docker.getContainer(containerId).changes();
    const parsed: unknown = Buffer.isBuffer(raw) ? JSON.parse(raw.toString() || "null") : raw;
    const diff = (parsed ?? []) as { Path: string }[];
    const mountPoints = new Set(["/tmp", "/var", "/var/tmp", "/run"]);
    expect(diff.filter((c) => !mountPoints.has(c.Path))).toEqual([]);
  });

  it("puts secrets in RAM for the workspace user only, never in Docker's config", async () => {
    const value = `sk-test-${Date.now()}-it's "quoted"`;
    await svc.stop(WS);
    const res = await svc.start({
      workspaceId: WS,
      ownerId: OWNER,
      template,
      secrets: { API_KEY: value },
    });
    containerId = res.containerId;
    expect(
      await exec(containerId, [
        "/bin/sh",
        "-c",
        ". /run/pocketdesk/env && printf '%s' \"$API_KEY\"",
      ]),
    ).toBe(value);
    expect(await exec(containerId, ["/bin/cat", "/run/pocketdesk/secrets/API_KEY"])).toBe(value);
    const mounts = await exec(containerId, ["/bin/cat", "/proc/mounts"]);
    expect(mounts).toMatch(/^tmpfs \/run\/pocketdesk tmpfs .*mode=700.*uid=1000/m);
    const info = await docker.getContainer(containerId).inspect();
    expect(JSON.stringify(info)).not.toContain("sk-test-");
    expect(await exec(containerId, ["/bin/cat", "/home/pocketdesk/.bashrc"])).toContain(
      "pocketdesk-secrets",
    );
  });

  it("is idempotent: starting again reuses the same container", async () => {
    const again = await svc.start({ workspaceId: WS, ownerId: OWNER, template });
    expect(again.containerId).toBe(containerId);
  });

  it("forgets /tmp across a restart", async () => {
    await svc.stop(WS);
    const res = await svc.start({ workspaceId: WS, ownerId: OWNER, template });
    containerId = res.containerId;
    const out = await exec(containerId, [
      "/bin/sh",
      "-c",
      "/bin/cat /tmp/session.txt 2>&1 || echo GONE",
    ]);
    expect(out).toContain("GONE");
  });

  it("file tools: read/list/search/write inside home, and refuse to leave it", async () => {
    const files = new WorkspaceFiles(rt);
    await files.write(WS, "proj/notes.md", Buffer.from("# Notes\nfind me here\n"));
    expect((await files.read(WS, "proj/notes.md")).content).toContain("find me here");
    expect((await files.list(WS, "proj")).entries.map((e) => e.name)).toEqual(["notes.md"]);
    expect((await files.search(WS, "find me")).matches[0]).toMatchObject({
      file: "proj/notes.md",
      line: 2,
    });
    // A symlink pointing out of home, ../ and absolute paths are all refused.
    await exec(containerId, ["/bin/ln", "-s", "/etc", `${HOME_DIR}/escape`]);
    for (const p of ["escape/passwd", "../../etc/passwd", "/etc/passwd", "/run/pocketdesk/env"])
      await expect(files.read(WS, p), p).rejects.toMatchObject({ code: "escape" });
    await expect(files.write(WS, "../evil", Buffer.from("x"))).rejects.toMatchObject({
      code: "escape",
    });
    await expect(files.read(WS, "nope.txt")).rejects.toMatchObject({ code: "not_found" });
  });

  it("red team: no path trick reads a file outside home", async () => {
    const files = new WorkspaceFiles(rt);
    await exec(containerId, ["/bin/sh", "-c", "echo CANARY-OUTSIDE > /tmp/canary"]);
    const H = HOME_DIR;
    await exec(containerId, [
      "/bin/sh",
      "-c",
      `cd ${H} && ln -sf /tmp tmp-link && ln -sf /proc/self/root rootlink && ln -sf loop2 loop1 && ln -sf loop1 loop2 && mkdir -p d && ln -sf ../tmp-link d/chain`,
    ]);
    const attempts = [
      "../../tmp/canary",
      "/tmp/canary",
      "tmp-link/canary",
      "rootlink/tmp/canary",
      "d/chain/canary",
      "a/../../../../tmp/canary",
      "./../pocketdesk/../../tmp/canary",
      `${H}/../../tmp/canary`,
      "loop1",
      "x\n/tmp/canary",
      `${"a/".repeat(900)}../../tmp/canary`,
    ];
    for (const p of attempts) {
      const r = await files.read(WS, p).then(
        (x) => x.content ?? "",
        (e: { code?: string }) => `ERR:${e.code}`,
      );
      expect(r, p).not.toContain("CANARY-OUTSIDE");
    }
    const listed = await files.list(WS, "tmp-link").then(
      (x) => JSON.stringify(x),
      (e: { code?: string }) => `ERR:${e.code}`,
    );
    expect(listed).not.toContain("canary");
    const found = await files.search(WS, "CANARY-OUTSIDE").then((x) => x.matches.length);
    expect(found).toBe(0);
  });

  it("execCapture caps output and kills runaway commands", async () => {
    const big = await rt.execCapture(WS, ["/usr/bin/yes"], { maxBytes: 1000, timeoutS: 2 });
    expect(big.stdout.length).toBe(1000);
    expect(big.truncated).toBe(true);
    expect(big.timedOut).toBe(true);
    const ok = await rt.execCapture(WS, ["/usr/bin/id", "-u"], { maxBytes: 1000, timeoutS: 5 });
    expect(ok.stdout.toString().trim()).toBe("1000");
    expect(ok.exitCode).toBe(0);
  });

  it("agent shell: runs as uid 1000 in home, cwd can't leave it, output capped, runaway killed", async () => {
    const sh = new WorkspaceShell(rt);
    const r = await sh.exec(
      WS,
      "id -u; echo hi > made-by-agent.txt; cat made-by-agent.txt",
      "proj",
    );
    expect(r.stdout.split("\n").slice(0, 2)).toEqual(["1000", "hi"]);
    expect(r.exitCode).toBe(0);
    await expect(sh.exec(WS, "true", "../../etc")).rejects.toMatchObject({ code: "escape" });
    const loud = await sh.exec(WS, "yes", ".", 2, 2048);
    expect(loud.stdout.length).toBe(2048);
    expect(loud.timedOut).toBe(true);
    const fail = await sh.exec(WS, "exit 3");
    expect(fail.exitCode).toBe(3);
  });

  it("snapshots: create, list, restore (files added later are removed, snapshots kept)", async () => {
    const sh = new WorkspaceShell(rt);
    const files = new WorkspaceFiles(rt);
    await files.write(WS, "keep.txt", Buffer.from("v1"));
    const snap = await sh.snapshot(WS, "before-agent");
    expect(snap.bytes).toBeGreaterThan(0);
    await files.write(WS, "keep.txt", Buffer.from("v2 broken"));
    await files.write(WS, "junk.txt", Buffer.from("junk"));
    expect((await sh.snapshots(WS)).map((s) => s.name)).toContain("before-agent");
    await sh.restore(WS, "before-agent");
    expect((await files.read(WS, "keep.txt")).content).toBe("v1");
    await expect(files.read(WS, "junk.txt")).rejects.toMatchObject({ code: "not_found" });
    expect((await sh.snapshots(WS)).map((s) => s.name)).toContain("before-agent");
    await expect(sh.restore(WS, "nope")).rejects.toMatchObject({ code: "not_found" });
  });

  it("warms a template image in a throwaway locked-down container", async () => {
    const { Warmer } = await import("./warmer.js");
    const w = new Warmer(
      rt,
      new Map([["itest", { ...template, startCommand: ["/bin/sleep", "1"] }]]),
      {
        imagePrefix: "pocketdesk-itest",
      },
    );
    // The itest image has no `true`; warming runs `true`, which fails fast but still loads layers.
    const [s] = await w.warmOnce();
    expect(s).toMatchObject({ template: "itest", present: true });
    const left = await docker.listContainers({
      all: true,
      filters: { label: ["dev.pocketdesk.warm=true"] },
    });
    expect(left).toHaveLength(0);
  });

  it("stop removes the container and network but keeps the home volume", async () => {
    await svc.stop(WS);
    expect(await svc.status(WS)).toBe("missing");
    await expect(docker.getNetwork(names.network(WS)).inspect()).rejects.toMatchObject({
      statusCode: 404,
    });
    const vol = await docker.getVolume(names.homeVolume(OWNER)).inspect();
    expect(vol.Name).toBe(names.homeVolume(OWNER));
  });
});

describe.skipIf(!enabled)("image build + repo setup (real Docker, stand-in apt/git)", () => {
  const rt = new DockerRuntime(docker);
  const WS2 = `itest-setup-${Date.now().toString(36)}`;
  const OWNER2 = `itest-setup-owner-${Date.now().toString(36)}`;
  const tools = TemplateManifest.parse({
    name: "tools",
    title: "t",
    description: "d",
    kind: "code",
    uiPort: 8080,
    startCommand: ["/bin/sleep", "300"],
    limits: { cpus: 0.5, memoryMb: 256, diskGb: 1 },
  });
  const svc = new WorkspaceService(rt, new VolumeHomeStore((n, o) => rt.ensureVolume(n, o)), {
    imagePrefix: "pocketdesk-itest",
    stopTimeoutS: 1,
  });
  let tag = "";

  beforeAll(() => {
    const script = fileURLToPath(new URL("../../test/build-itest-tools-image.sh", import.meta.url));
    execFileSync(script, ["pocketdesk-itest/tools:latest"], { stdio: "inherit" });
  }, 180_000);
  afterAll(async () => {
    await svc.stop(WS2).catch(() => undefined);
    await docker
      .getVolume(`pd-home-${OWNER2}`)
      .remove()
      .catch(() => undefined);
    if (tag)
      await docker
        .getImage(tag)
        .remove({ force: true })
        .catch(() => undefined);
  });

  it("builds the template + packages image with BuildKit and caches it", async () => {
    const b = new ImageBuilder(rt, { imagePrefix: "pocketdesk-itest" });
    const first = await b.build(tools, ["ffmpeg", "libpq-dev"]);
    tag = first.image!;
    expect(first.cached).toBe(false);
    expect(first.log.join("\n")).toMatch(/Setting up ffmpeg/);
    expect((await b.build(tools, ["libpq-dev", "ffmpeg"])).cached).toBe(true);
    const info = await docker.getImage(tag).inspect();
    expect(info.Config.User).toBe("1000:1000");
  }, 180_000);

  it("starts from the built image and runs repo setup with a live log", async () => {
    await svc.start({ workspaceId: WS2, ownerId: OWNER2, template: tools, image: tag });
    const runner = new SetupRunner(rt);
    runner.start(WS2, {
      repoUrl: "https://github.com/me/app",
      sha: "d".repeat(40),
      dir: "app",
      commands: ["echo building", "echo done-ok"],
    });
    for (let i = 0; i < 100 && runner.get(WS2).state === "running"; i++)
      await new Promise((r) => setTimeout(r, 100));
    const st = runner.get(WS2);
    expect(st.state).toBe("done");
    expect(st.lines).toEqual(
      expect.arrayContaining([
        "$ git clone https://github.com/me/app",
        "building",
        "done-ok",
        "$ setup finished",
      ]),
    );
    expect(
      await exec((await docker.getContainer(`pd-ws-${WS2}`).inspect()).Id, [
        "/bin/cat",
        "/home/pocketdesk/app/.git/origin",
      ]),
    ).toBe("https://github.com/me/app");
    expect(
      await exec((await docker.getContainer(`pd-ws-${WS2}`).inspect()).Id, [
        "/bin/cat",
        "/var/lib/fake-apt/installed",
      ]),
    ).toBe("ffmpeg\nlibpq-dev");
  }, 60_000);

  it("collects session activity inside the container (tools that are missing are skipped)", async () => {
    const { COLLECT_SCRIPT } = await import("./collect.js");
    await exec((await docker.getContainer(`pd-ws-${WS2}`).inspect()).Id, [
      "/bin/sh",
      "-c",
      "echo 'python train.py' > /home/pocketdesk/.bash_history",
    ]);
    const lines: string[] = [];
    const code = await rt.execStream(WS2, ["/bin/sh", "-s"], Buffer.from(COLLECT_SCRIPT), (l) =>
      lines.push(l),
    );
    expect(code).toBe(0);
    expect(lines).toEqual(
      expect.arrayContaining([
        "## shell history (last 200)",
        "python train.py",
        "## git",
        "## running",
      ]),
    );
  }, 30_000);

  it("reports a failing setup command", async () => {
    const runner = new SetupRunner(rt);
    runner.start(WS2, {
      repoUrl: "https://github.com/me/app",
      sha: "d".repeat(40),
      dir: "app",
      commands: ["echo trying", "exit 7"],
    });
    for (let i = 0; i < 100 && runner.get(WS2).state === "running"; i++)
      await new Promise((r) => setTimeout(r, 100));
    expect(runner.get(WS2)).toMatchObject({ state: "failed", exitCode: 7 });
  }, 60_000);
});
