import Fastify, { type FastifyInstance } from "fastify";
import { timingSafeEqual } from "node:crypto";
import type { HealthResponse } from "@pocketdesk/core";

export interface WorkerOptions {
  /** Shared secret the web app sends as `Authorization: Bearer <token>`. */
  workerToken: string;
  version?: string;
  logger?: boolean;
}

function tokensMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function buildServer(opts: WorkerOptions): FastifyInstance {
  if (!opts.workerToken || opts.workerToken.length < 16) {
    throw new Error("WORKER_TOKEN must be set and at least 16 characters");
  }
  const app = Fastify({ logger: opts.logger ?? false });

  // Public liveness check: reveals nothing sensitive.
  app.get("/health", async (): Promise<HealthResponse> => ({
    status: "ok",
    service: "worker",
    version: opts.version ?? "0.0.0",
    time: new Date().toISOString(),
  }));

  // Everything under /v1 is internal and requires the shared token (workspace lifecycle lands here in M1).
  app.register(
    async (api) => {
      api.addHook("onRequest", async (req, reply) => {
        const header = req.headers.authorization ?? "";
        const token = header.startsWith("Bearer ") ? header.slice(7) : "";
        if (!tokensMatch(token, opts.workerToken)) {
          return reply.code(401).send({ error: "unauthorized" });
        }
      });
      api.get("/whoami", async () => ({ caller: "web" }));
    },
    { prefix: "/v1" },
  );

  return app;
}
