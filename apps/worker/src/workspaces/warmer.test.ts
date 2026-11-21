import { TemplateManifest } from "@pocketdesk/core";
import { describe, expect, it } from "vitest";
import { FakeRuntime } from "./fake-runtime.js";
import { Warmer } from "./warmer.js";

const tpl = (name: string) =>
  TemplateManifest.parse({
    name,
    title: name,
    description: "d",
    kind: "code",
    uiPort: 8080,
    startCommand: ["x"],
  });

describe("Warmer", () => {
  it("warms images that exist and reports the missing ones", async () => {
    const rt = new FakeRuntime();
    rt.images.add("pocketdesk/python-ds:latest");
    const w = new Warmer(
      rt,
      new Map([
        ["python-ds", tpl("python-ds")],
        ["rust", tpl("rust")],
      ]),
    );
    const report = await w.warmOnce();
    expect(rt.warmed).toEqual(["pocketdesk/python-ds:latest"]);
    expect(report.find((r) => r.template === "python-ds")).toMatchObject({
      present: true,
      warmMs: 5,
    });
    expect(report.find((r) => r.template === "rust")?.error).toMatch(/image missing: build it/);
  });
});
