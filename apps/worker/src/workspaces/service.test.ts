import { TemplateManifest } from "@pocketdesk/core";
import { describe, expect, it } from "vitest";
import { FakeRuntime } from "./fake-runtime.js";
import { VolumeHomeStore } from "../storage/home-store.js";
import { WorkspaceService } from "./service.js";

const template = TemplateManifest.parse({
  name: "python-ds",
  title: "Python",
  description: "d",
  kind: "code",
  uiPort: 8080,
  startCommand: ["sleep", "infinity"],
});

describe("WorkspaceService", () => {
  it("creates the home volume and network before running the container", async () => {
    const rt = new FakeRuntime();
    const svc = new WorkspaceService(rt, new VolumeHomeStore((n) => rt.ensureVolume(n)));
    const res = await svc.start({ workspaceId: "ws-one", ownerId: "u1", template });
    expect(rt.calls).toEqual([
      "hasGvisor",
      "ensureVolume:pd-home-u1",
      "ensureNetwork:ws-one",
      "run:pd-ws-ws-one",
    ]);
    expect(res).toMatchObject({ runtime: "runc", upstream: "pd-ws-ws-one:8080" });
    expect(await svc.status("ws-one")).toBe("running");
  });

  it("joins the Caddy edge to the workspace network on start and leaves on stop", async () => {
    const rt = new FakeRuntime();
    const svc = new WorkspaceService(rt, new VolumeHomeStore((n) => rt.ensureVolume(n)), {
      edgeContainer: "pocketdesk-caddy",
    });
    await svc.start({ workspaceId: "ws-edge", ownerId: "u1", template });
    expect(rt.connected.has("ws-edge:pocketdesk-caddy")).toBe(true);
    await svc.stop("ws-edge");
    expect(rt.connected.size).toBe(0);
    const order = rt.calls.filter((c) => /^(stop|disconnect|removeNetwork)/.test(c));
    expect(order).toEqual([
      "stop:ws-edge",
      "disconnect:ws-edge:pocketdesk-caddy",
      "removeNetwork:ws-edge",
    ]);
  });

  it("uses gVisor when the host has it, and checks only once", async () => {
    const rt = new FakeRuntime(true);
    const svc = new WorkspaceService(rt, new VolumeHomeStore((n) => rt.ensureVolume(n)));
    await svc.start({ workspaceId: "ws-a", ownerId: "u1", template });
    await svc.start({ workspaceId: "ws-b", ownerId: "u1", template });
    expect(rt.specs.every((s) => s.HostConfig.Runtime === "runsc")).toBe(true);
    expect(rt.calls.filter((c) => c === "hasGvisor")).toHaveLength(1);
  });

  it("stop removes the container and its network but keeps the home volume", async () => {
    const rt = new FakeRuntime();
    const svc = new WorkspaceService(rt, new VolumeHomeStore((n) => rt.ensureVolume(n)));
    await svc.start({ workspaceId: "ws-two", ownerId: "u2", template });
    await svc.stop("ws-two");
    expect(await svc.status("ws-two")).toBe("missing");
    expect(rt.networks.has("ws-two")).toBe(false);
    expect(rt.volumes.has("pd-home-u2")).toBe(true);
  });

  it("serialises start and stop on the same workspace", async () => {
    const rt = new FakeRuntime();
    const svc = new WorkspaceService(rt, new VolumeHomeStore((n) => rt.ensureVolume(n)));
    await Promise.all([
      svc.start({ workspaceId: "ws-race", ownerId: "u3", template }),
      svc.stop("ws-race"),
      svc.start({ workspaceId: "ws-race", ownerId: "u3", template }),
    ]);
    const order = rt.calls.filter((c) => c.startsWith("run:") || c.startsWith("stop:"));
    expect(order).toEqual(["run:pd-ws-ws-race", "stop:ws-race", "run:pd-ws-ws-race"]);
    expect(await svc.status("ws-race")).toBe("running");
  });
});
