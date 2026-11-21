import { describe, expect, it } from "vitest";
import { HealthResponse, TemplateManifest, WorkspaceId } from "./schemas.js";
import manifest from "../../../templates/python-ds/pocketdesk.json";

describe("WorkspaceId", () => {
  it("accepts URL-safe ids", () => {
    expect(WorkspaceId.safeParse("my-app-1").success).toBe(true);
  });
  it("rejects ids that could escape a URL path", () => {
    for (const bad of ["../etc", "My App", "a", "x".repeat(41), "-leading"]) {
      expect(WorkspaceId.safeParse(bad).success).toBe(false);
    }
  });
});

describe("TemplateManifest", () => {
  it("parses the python-ds template and applies default limits", () => {
    const parsed = TemplateManifest.parse(manifest);
    expect(parsed.name).toBe("python-ds");
    expect(parsed.limits.cpus).toBe(2);
    expect(parsed.limits.memoryMb).toBe(4096);
  });
});

describe("HealthResponse", () => {
  it("requires an ISO timestamp", () => {
    const ok = HealthResponse.safeParse({
      status: "ok",
      service: "worker",
      version: "0.0.0",
      time: new Date().toISOString(),
    });
    expect(ok.success).toBe(true);
    expect(
      HealthResponse.safeParse({ status: "ok", service: "w", version: "0", time: "x" }).success,
    ).toBe(false);
  });
});
