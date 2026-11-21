import { TemplateManifest } from "@pocketdesk/core";
import { describe, expect, it } from "vitest";
import type { HomeMount, HomeStore } from "../storage/home-store.js";
import { FakeRuntime } from "./fake-runtime.js";
import { WorkspaceService } from "./service.js";
import { buildContainerSpec } from "./spec.js";

const template = TemplateManifest.parse({
  name: "python-ds",
  title: "P",
  description: "d",
  kind: "code",
  uiPort: 8080,
  startCommand: ["sleep", "infinity"],
});

class FakeHomes implements HomeStore {
  readonly kind = "luks" as const;
  open = new Set<string>();
  keysSeen: string[] = [];
  async acquire(owner: string, key: Buffer | undefined): Promise<HomeMount> {
    this.keysSeen.push(key?.toString("hex") ?? "");
    this.open.add(owner);
    return { kind: "bind", path: `/var/lib/pocketdesk/mnt/${owner}` };
  }
  async release(owner: string) {
    this.open.delete(owner);
  }
}

describe("WorkspaceService with encrypted homes", () => {
  it("binds the unlocked home and zeroes the key after use", async () => {
    const rt = new FakeRuntime();
    const homes = new FakeHomes();
    const svc = new WorkspaceService(rt, homes);
    const key = Buffer.alloc(32, 9);
    const res = await svc.start({ workspaceId: "ws-a", ownerId: "u1", template, homeKey: key });
    expect(res.homeStorage).toBe("luks");
    expect(rt.specs[0]!.HostConfig.Binds).toEqual([
      "/var/lib/pocketdesk/mnt/u1:/home/pocketdesk:rw",
    ]);
    expect(homes.keysSeen[0]).toBe("09".repeat(32));
    expect(key.equals(Buffer.alloc(32))).toBe(true);
  });

  it("locks the home only when the owner's last workspace stops", async () => {
    const rt = new FakeRuntime();
    const homes = new FakeHomes();
    const svc = new WorkspaceService(rt, homes);
    await svc.start({ workspaceId: "ws-a", ownerId: "u1", template, homeKey: Buffer.alloc(32, 1) });
    await svc.start({ workspaceId: "ws-b", ownerId: "u1", template, homeKey: Buffer.alloc(32, 1) });
    await svc.stop("ws-a");
    expect(homes.open.has("u1")).toBe(true);
    await svc.stop("ws-b");
    expect(homes.open.has("u1")).toBe(false);
  });

  it("locks the home again if the container fails to start", async () => {
    const rt = new FakeRuntime();
    rt.run = async () => {
      throw new Error("boom");
    };
    const homes = new FakeHomes();
    const svc = new WorkspaceService(rt, homes);
    const key = Buffer.alloc(32, 3);
    await expect(
      svc.start({ workspaceId: "ws-a", ownerId: "u1", template, homeKey: key }),
    ).rejects.toThrow();
    expect(homes.open.size).toBe(0);
    expect(key.equals(Buffer.alloc(32))).toBe(true);
  });
});

describe("home bind safety", () => {
  const base = { workspaceId: "ws-a", ownerId: "u1", template };
  it("only allows the owner's unlocked home path", () => {
    for (const path of [
      "/var/run/docker.sock",
      "/",
      "/etc",
      "/var/lib/pocketdesk/mnt/../../etc",
      "/home/user",
      "relative/mnt/u1",
    ]) {
      expect(() => buildContainerSpec({ ...base, home: { kind: "bind", path } })).toThrow();
    }
    expect(() => buildContainerSpec({ ...base, home: { kind: "volume", name: "/etc" } })).toThrow();
    expect(
      buildContainerSpec({ ...base, home: { kind: "bind", path: "/srv/pd/mnt/u1" } }).HostConfig
        .Binds,
    ).toEqual(["/srv/pd/mnt/u1:/home/pocketdesk:rw"]);
  });
});
