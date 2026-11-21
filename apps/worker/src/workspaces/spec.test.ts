import { TemplateManifest } from "@pocketdesk/core";
import { describe, expect, it } from "vitest";
import { buildContainerSpec, HOME_DIR, names } from "./spec.js";

const template = TemplateManifest.parse({
  name: "python-ds",
  title: "Python",
  description: "Python data science",
  kind: "code",
  uiPort: 8080,
  ports: [8888],
  startCommand: ["code-server", "--bind-addr", "0.0.0.0:8080"],
});
const req = { workspaceId: "my-app", ownerId: "user-123", template };

describe("buildContainerSpec security invariants", () => {
  const spec = buildContainerSpec(req);
  const hc = spec.HostConfig;

  it("runs as the non-root workspace user", () => {
    expect(spec.User).toBe("1000:1000");
  });

  it("drops every capability and blocks privilege escalation", () => {
    expect(hc.Privileged).toBe(false);
    expect(hc.CapDrop).toEqual(["ALL"]);
    expect(hc.CapAdd).toEqual([]);
    expect(hc.SecurityOpt).toContain("no-new-privileges:true");
  });

  it("never mounts the Docker socket or any host path", () => {
    expect(hc.Binds).toEqual([`pd-home-user-123:${HOME_DIR}:rw`]);
    for (const bind of hc.Binds) {
      expect(bind).not.toMatch(/docker\.sock|^\//);
    }
    expect(hc.Devices).toEqual([]);
  });

  it("shares no host namespaces and publishes no host ports", () => {
    expect(hc.NetworkMode).toBe("pd-net-my-app");
    expect(hc.NetworkMode).not.toBe("host");
    expect(hc.PidMode).toBe("");
    expect(hc.IpcMode).toBe("private");
    expect(hc.PortBindings).toEqual({});
  });

  it("applies resource limits, no extra swap, a pid cap and no core dumps", () => {
    expect(hc.NanoCpus).toBe(2e9);
    expect(hc.Memory).toBe(4096 * 1024 * 1024);
    expect(hc.MemorySwap).toBe(hc.Memory);
    expect(hc.PidsLimit).toBeGreaterThan(0);
    expect(hc.Ulimits).toContainEqual({ Name: "core", Soft: 0, Hard: 0 });
  });

  it("labels the container so the worker can find and clean it up", () => {
    expect(spec.Labels).toMatchObject({
      "dev.pocketdesk.managed": "true",
      "dev.pocketdesk.workspace": "my-app",
      "dev.pocketdesk.owner": "user-123",
    });
  });
});

describe("buildContainerSpec options", () => {
  it("lets limits override the template defaults", () => {
    const spec = buildContainerSpec({ ...req, limits: { cpus: 1, memoryMb: 1024 } });
    expect(spec.HostConfig.NanoCpus).toBe(1e9);
    expect(spec.HostConfig.Memory).toBe(1024 * 1024 * 1024);
  });

  it("uses gVisor when asked and the configured image", () => {
    const spec = buildContainerSpec(req, {
      runtime: "runsc",
      imagePrefix: "ghcr.io/me",
      imageTag: "v1",
    });
    expect(spec.HostConfig.Runtime).toBe("runsc");
    expect(spec.Image).toBe("ghcr.io/me/python-ds:v1");
  });

  it("exposes the UI port and preview ports on the private network only", () => {
    expect(Object.keys(buildContainerSpec(req).ExposedPorts)).toEqual(["8080/tcp", "8888/tcp"]);
  });

  it("gives every workspace bridge a firewall-matchable name within Linux's 15-char limit", () => {
    const a = names.bridge("my-app");
    expect(a).toMatch(/^pdw[0-9a-f]{12}$/);
    expect(a.length).toBeLessThanOrEqual(15);
    expect(names.bridge("my-app")).toBe(a);
    expect(names.bridge("my-app-2")).not.toBe(a);
  });

  it("strips unsafe characters from volume names", () => {
    expect(names.homeVolume("a/b:c d")).toBe("pd-home-abcd");
  });
});

describe("RAM-only writable paths", () => {
  it("makes the root filesystem read-only and puts /tmp, /var/tmp and /run in RAM", () => {
    const spec = buildContainerSpec(req);
    expect(spec.HostConfig.ReadonlyRootfs).toBe(true);
    expect(Object.keys(spec.HostConfig.Tmpfs).sort()).toEqual([
      "/run",
      "/run/pocketdesk",
      "/tmp",
      "/var/tmp",
    ]);
    expect(spec.HostConfig.Tmpfs["/run/pocketdesk"]).toContain("mode=0700,uid=1000,gid=1000");
    expect(spec.HostConfig.Tmpfs["/tmp"]).toBe("rw,nosuid,nodev,size=512m,mode=1777");
    for (const opts of Object.values(spec.HostConfig.Tmpfs)) {
      expect(opts).toMatch(/nosuid/);
      expect(opts).toMatch(/nodev/);
      expect(opts).toMatch(/size=\d+m/);
    }
  });

  it("uses the template's tmp size", () => {
    const big = TemplateManifest.parse({ ...template, tmpMb: 2048 });
    expect(buildContainerSpec({ ...req, template: big }).HostConfig.Tmpfs["/tmp"]).toContain(
      "size=2048m",
    );
  });

  it("binds the session's scratch volume only from the expected place", () => {
    const ok = buildContainerSpec({ ...req, scratch: "/var/lib/pocketdesk/scratch-mnt/my-app" });
    expect(ok.HostConfig.Binds).toContain("/var/lib/pocketdesk/scratch-mnt/my-app:/scratch:rw");
    for (const scratch of [
      "/etc",
      "/var/lib/pocketdesk/scratch-mnt/other-ws",
      "/x/scratch-mnt/../../etc",
      "/var/lib/pocketdesk/mnt/my-app",
    ]) {
      expect(() => buildContainerSpec({ ...req, scratch })).toThrow();
    }
    expect(buildContainerSpec(req).HostConfig.Binds).toHaveLength(1);
  });
});

describe("Lab mode", () => {
  const labTemplate = { ...template, labArgs: ["--disable-file-downloads"] };
  it("appends the template's lab args and sets PD_LAB only when asked", () => {
    const lab = buildContainerSpec({ ...req, template: labTemplate, lab: true });
    expect(lab.Cmd).toEqual([...template.startCommand, "--disable-file-downloads"]);
    expect(lab.Env).toContain("PD_LAB=1");
    const normal = buildContainerSpec({ ...req, template: labTemplate });
    expect(normal.Cmd).toEqual(template.startCommand);
    expect(normal.Env).not.toContain("PD_LAB=1");
  });
});
