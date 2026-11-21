import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadTemplates } from "./templates.js";

describe("loadTemplates", () => {
  it("loads and validates the repo's templates", async () => {
    const dir = fileURLToPath(new URL("../../../../templates", import.meta.url));
    const templates = await loadTemplates(dir);
    expect([...templates.keys()].sort()).toEqual(["desktop", "node-web", "python-ds", "rust"]);
    expect(templates.get("python-ds")?.uiPort).toBe(8080);
    expect(templates.get("desktop")).toMatchObject({ kind: "desktop", uiPort: 6901 });
    // Every template turns something off in Lab mode.
    for (const t of templates.values()) expect(t.labArgs.length, t.name).toBeGreaterThan(0);
  });
});
