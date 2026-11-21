import { HealthResponse, TemplateManifest } from "@pocketdesk/core";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "./server.js";
import { FakeRuntime } from "./workspaces/fake-runtime.js";
import { VolumeHomeStore } from "./storage/home-store.js";
import { WorkspaceService } from "./workspaces/service.js";

const TOKEN = "test-token-0123456789";
const auth = { authorization: `Bearer ${TOKEN}` };
const templates = new Map([
  [
    "python-ds",
    TemplateManifest.parse({
      name: "python-ds",
      title: "Python",
      description: "d",
      kind: "code",
      uiPort: 8080,
      startCommand: ["sleep", "infinity"],
    }),
  ],
]);

let app: ReturnType<typeof buildServer> | undefined;
function make() {
  const runtime = new FakeRuntime();
  app = buildServer({
    workerToken: TOKEN,
    service: new WorkspaceService(
      runtime,
      new VolumeHomeStore(
        (n) => runtime.ensureVolume(n),
        (n) => runtime.removeVolume(n),
      ),
    ),
    templates,
  });
  return { app, runtime };
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe("worker server basics", () => {
  it("refuses to start without a strong token", () => {
    expect(() =>
      buildServer({
        workerToken: "short",
        service: new WorkspaceService(new FakeRuntime(), new VolumeHomeStore(async () => {})),
        templates,
      }),
    ).toThrow();
  });

  it("serves a valid /health response without a token", async () => {
    const { app } = make();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(HealthResponse.safeParse(res.json()).success).toBe(true);
  });

  it("rejects internal routes without the right token", async () => {
    const { app } = make();
    for (const headers of [{}, { authorization: "Bearer wrong-token-0123456789" }]) {
      const res = await app.inject({ method: "POST", url: "/v1/workspaces/my-app/start", headers });
      expect(res.statusCode).toBe(401);
    }
  });
});

describe("workspace routes", () => {
  it("starts, reports and stops a workspace", async () => {
    const { app } = make();
    const start = await app.inject({
      method: "POST",
      url: "/v1/workspaces/my-app/start",
      headers: auth,
      payload: { ownerId: "user-1", template: "python-ds" },
    });
    expect(start.statusCode).toBe(200);
    expect(start.json()).toMatchObject({ workspaceId: "my-app", upstream: "pd-ws-my-app:8080" });

    const status = await app.inject({ method: "GET", url: "/v1/workspaces/my-app", headers: auth });
    expect(status.json()).toEqual({ workspaceId: "my-app", state: "running" });

    const stop = await app.inject({
      method: "POST",
      url: "/v1/workspaces/my-app/stop",
      headers: auth,
    });
    expect(stop.statusCode).toBe(204);
    const after = await app.inject({ method: "GET", url: "/v1/workspaces/my-app", headers: auth });
    expect(after.json().state).toBe("missing");
  });

  it("rejects unsafe workspace ids and owner ids", async () => {
    const { app, runtime } = make();
    for (const [url, ownerId] of [
      ["/v1/workspaces/..%2Fetc/start", "user-1"],
      ["/v1/workspaces/My_App/start", "user-1"],
      ["/v1/workspaces/my-app/start", "../../root"],
    ] as const) {
      const res = await app.inject({
        method: "POST",
        url,
        headers: auth,
        payload: { ownerId, template: "python-ds" },
      });
      expect(res.statusCode).toBe(400);
    }
    expect(runtime.calls).toEqual([]);
  });

  it("requires a well-formed home key when homes are encrypted", async () => {
    const runtime = new FakeRuntime();
    let seenKey: string | undefined;
    const homes = {
      kind: "luks" as const,
      acquire: async (_o: string, key?: Buffer) => {
        seenKey = key?.toString("hex");
        return { kind: "bind" as const, path: "/var/lib/pocketdesk/mnt/user-1" };
      },
      release: async () => {},
    };
    app = buildServer({
      workerToken: TOKEN,
      service: new WorkspaceService(runtime, homes),
      templates,
      homeStorage: "luks",
    });
    const start = (payload: object) =>
      app!.inject({ method: "POST", url: "/v1/workspaces/my-app/start", headers: auth, payload });
    expect((await start({ ownerId: "user-1", template: "python-ds" })).statusCode).toBe(400);
    expect(
      (await start({ ownerId: "user-1", template: "python-ds", homeKey: "short" })).statusCode,
    ).toBe(400);
    const key = Buffer.alloc(32, 5).toString("base64");
    const ok = await start({ ownerId: "user-1", template: "python-ds", homeKey: key });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().homeStorage).toBe("luks");
    expect(seenKey).toBe("05".repeat(32));
    const info = await app.inject({ method: "GET", url: "/v1/info", headers: auth });
    expect(info.json()).toEqual({ homeStorage: "luks" });
  });

  it("burns a home only when none of the owner's workspaces run", async () => {
    const { app } = make();
    const burn = (owner: string, payload: object = {}) =>
      app.inject({ method: "POST", url: `/v1/homes/${owner}/burn`, headers: auth, payload });
    await app.inject({
      method: "POST",
      url: "/v1/workspaces/my-app/start",
      headers: auth,
      payload: { ownerId: "user-1", template: "python-ds" },
    });
    expect((await burn("user-1")).statusCode).toBe(409);
    await app.inject({ method: "POST", url: "/v1/workspaces/my-app/stop", headers: auth });
    const ok = await burn("user-1");
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ storage: "volume", existed: true, deleted: true });
    expect((await burn(encodeURIComponent("../root"))).statusCode).toBe(400);
    expect((await burn("user-1", { fullPasses: 7 })).statusCode).toBe(400);
    expect(
      (await app.inject({ method: "POST", url: "/v1/homes/user-1/burn", payload: {} })).statusCode,
    ).toBe(401);
  });

  it("lists templates", async () => {
    const { app } = make();
    const res = await app.inject({ method: "GET", url: "/v1/templates", headers: auth });
    expect(res.json().templates).toEqual([
      expect.objectContaining({ name: "python-ds", uiPort: 8080, kind: "code" }),
    ]);
  });

  it("returns 404 for an unknown template", async () => {
    const { app } = make();
    const res = await app.inject({
      method: "POST",
      url: "/v1/workspaces/my-app/start",
      headers: auth,
      payload: { ownerId: "user-1", template: "nope" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("rejects limits above the allowed maximum", async () => {
    const { app } = make();
    const res = await app.inject({
      method: "POST",
      url: "/v1/workspaces/my-app/start",
      headers: auth,
      payload: { ownerId: "user-1", template: "python-ds", limits: { cpus: 64 } },
    });
    expect(res.statusCode).toBe(400);
  });

  it("hides internal errors from the caller", async () => {
    const runtime = new FakeRuntime();
    runtime.run = async () => {
      throw new Error("docker: /var/lib/secret-path exploded");
    };
    app = buildServer({
      workerToken: TOKEN,
      service: new WorkspaceService(
        runtime,
        new VolumeHomeStore(
          (n) => runtime.ensureVolume(n),
          (n) => runtime.removeVolume(n),
        ),
      ),
      templates,
    });
    const res = await app.inject({
      method: "POST",
      url: "/v1/workspaces/my-app/start",
      headers: auth,
      payload: { ownerId: "user-1", template: "python-ds" },
    });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("secret-path");
  });
});

describe("file routes", () => {
  function makeWithRuntime() {
    const runtime = new FakeRuntime();
    const service = new WorkspaceService(
      runtime,
      new VolumeHomeStore(
        (n) => runtime.ensureVolume(n),
        (n) => runtime.removeVolume(n),
      ),
    );
    app = buildServer({ workerToken: TOKEN, service, templates, runtime });
    return { app, runtime, service };
  }
  const post = (a: NonNullable<typeof app>, op: string, body: object) =>
    a.inject({
      method: "POST",
      url: `/v1/workspaces/ws-one/files/${op}`,
      headers: auth,
      payload: body,
    });

  it("checks the owner and that the workspace runs, and maps escapes to 403", async () => {
    const { app, service, runtime } = makeWithRuntime();
    expect((await post(app, "read", { ownerId: "alice", path: "a" })).statusCode).toBe(404);
    await service.start({
      workspaceId: "ws-one",
      ownerId: "alice",
      template: templates.get("python-ds")!,
    });
    expect((await post(app, "read", { ownerId: "bob", path: "a" })).statusCode).toBe(404);

    runtime.onCapture = () => ({ exitCode: 64, stderr: "pd:escape" });
    const esc = await post(app, "read", { ownerId: "alice", path: "../../etc/passwd" });
    expect(esc.statusCode).toBe(403);
    // The path travels as an argument, never inside the script.
    const cmd = runtime.captures.at(-1)!.cmd;
    expect(cmd.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
    expect(cmd.slice(3)).toEqual(["pd-fs", "read", "../../etc/passwd", String(256 * 1024)]);

    runtime.onCapture = () => ({ exitCode: 0, stdout: "5\nhello" });
    const ok = await post(app, "read", { ownerId: "alice", path: "a.txt" });
    expect(ok.json()).toMatchObject({ size: 5, content: "hello", binary: false, truncated: false });

    await service.stop("ws-one");
    expect((await post(app, "read", { ownerId: "alice", path: "a" })).statusCode).toBe(404);
  });

  it("rejects odd globs", async () => {
    const { app } = makeWithRuntime();
    const res = await post(app, "search", { ownerId: "alice", query: "x", glob: "$(rm -rf ~)" });
    expect(res.statusCode).toBe(400);
  });
});
