import { TemplateManifest } from "@pocketdesk/core";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// Needs a real POSIX shell (/bin/sh, executable shebang scripts on PATH): runs in CI and WSL,
// skipped on plain Windows.
const noPosixShell = process.platform === "win32";
import { VolumeHomeStore } from "../storage/home-store.js";
import { FakeRuntime } from "./fake-runtime.js";
import { envFile, isValidSecretName, shellQuote, writeSecrets } from "./secrets.js";
import { WorkspaceService } from "./service.js";

describe("secret names and quoting", () => {
  it("accepts env-style names only, and not reserved ones", () => {
    for (const ok of ["OPENAI_API_KEY", "GH_TOKEN", "_X", "A1"])
      expect(isValidSecretName(ok)).toBe(true);
    for (const bad of [
      "path",
      "1ABC",
      "A-B",
      "A B",
      "HOME",
      "PATH",
      "LD_PRELOAD",
      "BASH_ENV",
      "POCKETDESK_X",
      "",
      "X".repeat(65),
      "A;rm",
    ]) {
      expect(isValidSecretName(bad)).toBe(false);
    }
  });

  it.skipIf(noPosixShell)("quotes values so the shell sees exactly the original bytes", () => {
    const nasty = `it's $(rm -rf ~) \`x\` "q" \\ \n $HOME ;|&`;
    const out = execFileSync("/bin/sh", [
      "-c",
      `${envFile({ V: nasty })} printf '%s' "$V"`,
    ]).toString();
    expect(out).toBe(nasty);
    expect(shellQuote("a'b")).toBe(`'a'\\''b'`);
  });

  it("refuses to build an env file with a bad name", () => {
    expect(() => envFile({ "A;B": "x" })).toThrow();
  });
});

describe("writeSecrets", () => {
  it("writes the env file and one file per secret, values only on stdin", async () => {
    const calls: { cmd: string[]; input?: string }[] = [];
    await writeSecrets(
      async (_id, cmd, input) => (calls.push({ cmd, input: input?.toString() }), 0),
      "ws-a",
      {
        GH_TOKEN: "ghp_secret",
        DB_URL: "postgres://u:p@h/db",
      },
    );
    expect(calls).toHaveLength(4);
    expect(calls[0]!.input).toBe(
      "export GH_TOKEN='ghp_secret'\nexport DB_URL='postgres://u:p@h/db'\n",
    );
    expect(calls[1]!.cmd.join(" ")).toContain("/run/pocketdesk/secrets/GH_TOKEN");
    expect(calls[1]!.input).toBe("ghp_secret");
    for (const c of calls) {
      expect(c.cmd.join(" ")).not.toContain("ghp_secret");
      expect(c.cmd.join(" ")).not.toContain("u:p@h");
    }
    expect(calls[3]!.cmd.join(" ")).toContain("pocketdesk-secrets");
  });

  it("does nothing without secrets and fails loudly if a write fails", async () => {
    let n = 0;
    await writeSecrets(async () => (n++, 0), "ws-a", {});
    expect(n).toBe(0);
    await expect(writeSecrets(async () => 1, "ws-a", { A: "b" })).rejects.toThrow(
      /writing secrets failed/,
    );
  });
});

describe("WorkspaceService secrets", () => {
  const template = TemplateManifest.parse({
    name: "t",
    title: "t",
    description: "d",
    kind: "code",
    uiPort: 8080,
    startCommand: ["x"],
  });
  it("writes secrets after the container starts, never into the container spec", async () => {
    const rt = new FakeRuntime();
    const svc = new WorkspaceService(rt, new VolumeHomeStore(async () => {}));
    await svc.start({
      workspaceId: "ws-a",
      ownerId: "u1",
      template,
      secrets: { API_KEY: "sk-123" },
    });
    expect(JSON.stringify(rt.specs[0])).not.toContain("sk-123");
    expect(rt.execs.map((e) => e.input).join("")).toContain("sk-123");
  });

  it("stops the container if secrets can't be written", async () => {
    const rt = new FakeRuntime();
    rt.execExit = 2;
    const svc = new WorkspaceService(rt, new VolumeHomeStore(async () => {}));
    await expect(
      svc.start({ workspaceId: "ws-a", ownerId: "u1", template, secrets: { API_KEY: "x" } }),
    ).rejects.toThrow();
    expect(await svc.status("ws-a")).toBe("missing");
  });
});
