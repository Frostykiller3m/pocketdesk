import { describe, expect, it } from "vitest";
import { isAllowedEmail } from "./allowlist";

describe("isAllowedEmail", () => {
  it("allows everyone when the list is empty", () => {
    expect(isAllowedEmail("x@y.z", "")).toBe(true);
    expect(isAllowedEmail("x@y.z", undefined)).toBe(true);
  });
  it("matches exact addresses and whole domains, case-insensitively", () => {
    const list = "Ana@Example.com, @uni.edu";
    expect(isAllowedEmail("ana@example.com", list)).toBe(true);
    expect(isAllowedEmail("bob@UNI.edu", list)).toBe(true);
    expect(isAllowedEmail("bob@example.com", list)).toBe(false);
    expect(isAllowedEmail("eve@evil-uni.edu", list)).toBe(false);
    expect(isAllowedEmail("eve@uni.edu.evil.com", list)).toBe(false);
    expect(isAllowedEmail(null, list)).toBe(false);
  });
});
