import { describe, expect, it } from "vitest";
import { sharedRepoUrl } from "./share";

describe("sharedRepoUrl", () => {
  it("prefers the url field", () => {
    expect(sharedRepoUrl({ repo: "https://github.com/a/b" })).toBe("https://github.com/a/b");
  });
  it("digs the link out of shared text", () => {
    expect(sharedRepoUrl({ text: "Check this https://github.com/me/my-app.js out" })).toBe(
      "https://github.com/me/my-app.js",
    );
  });
  it("falls back to whatever was typed", () => {
    expect(sharedRepoUrl({ repo: "me/app" })).toBe("me/app");
    expect(sharedRepoUrl({})).toBe("");
  });
});
