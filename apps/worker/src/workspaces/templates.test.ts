import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadTemplates } from "./templates.js";

describe("loadTemplates", () => {
  it("loads and validates the repo's templates", async () => {
    const dir = fileURLToPath(new URL("../../../../templates", import.meta.url));
    const templates = await loadTemplates(dir);
    expect(templates.get("python-ds")?.uiPort).toBe(8080);
  });
});
