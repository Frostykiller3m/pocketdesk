import { afterEach, describe, expect, it } from "vitest";
import { HealthResponse } from "@pocketdesk/core";
import { buildServer } from "./server.js";

const TOKEN = "test-token-0123456789";
let app: ReturnType<typeof buildServer> | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe("worker server", () => {
  it("refuses to start without a strong token", () => {
    expect(() => buildServer({ workerToken: "short" })).toThrow();
  });

  it("serves a valid /health response", async () => {
    app = buildServer({ workerToken: TOKEN });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(HealthResponse.safeParse(res.json()).success).toBe(true);
  });

  it("rejects internal routes without the token", async () => {
    app = buildServer({ workerToken: TOKEN });
    const none = await app.inject({ method: "GET", url: "/v1/whoami" });
    const wrong = await app.inject({
      method: "GET",
      url: "/v1/whoami",
      headers: { authorization: "Bearer wrong-token-0123456789" },
    });
    expect(none.statusCode).toBe(401);
    expect(wrong.statusCode).toBe(401);
  });

  it("accepts internal routes with the token", async () => {
    app = buildServer({ workerToken: TOKEN });
    const res = await app.inject({
      method: "GET",
      url: "/v1/whoami",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.statusCode).toBe(200);
  });
});
