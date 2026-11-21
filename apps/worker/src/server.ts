import Fastify, { type FastifyInstance } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  ResourceLimits,
  WorkspaceId,
  type HealthResponse,
  type TemplateManifest,
} from "@pocketdesk/core";
import { isValidSecretName, MAX_SECRET_BYTES, MAX_SECRETS } from "./workspaces/secrets.js";
import { BusyError, type WorkspaceService } from "./workspaces/service.js";

export interface WorkerOptions {
  /** Shared secret the web app sends as `Authorization: Bearer <token>`. */
  workerToken: string;
  service: WorkspaceService;
  templates: Map<string, TemplateManifest>;
  homeStorage?: "volume" | "luks";
  version?: string;
  logger?: boolean;
}

const OwnerId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const Params = z.object({ id: WorkspaceId });
const StartBody = z.object({
  ownerId: OwnerId,
  template: z.string().regex(/^[a-z0-9-]+$/),
  limits: ResourceLimits.partial().optional(),
  /** base64 of the owner's 32-byte home key; required when homes are LUKS-encrypted */
  homeKey: z
    .string()
    .regex(/^[A-Za-z0-9+/]{43}=$/)
    .optional(),
  secrets: z
    .record(z.string().refine(isValidSecretName), z.string().max(MAX_SECRET_BYTES))
    .refine((r) => Object.keys(r).length <= MAX_SECRETS)
    .optional(),
});

function tokensMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function buildServer(opts: WorkerOptions): FastifyInstance {
  if (!opts.workerToken || opts.workerToken.length < 16) {
    throw new Error("WORKER_TOKEN must be set and at least 16 characters");
  }
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 64 * 1024 });

  // Public liveness check: reveals nothing sensitive.
  app.get("/health", async (): Promise<HealthResponse> => ({
    status: "ok",
    service: "worker",
    version: opts.version ?? "0.0.0",
    time: new Date().toISOString(),
  }));

  // Everything under /v1 is internal and requires the shared token.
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
      api.get("/info", async () => ({ homeStorage: opts.homeStorage ?? "volume" }));

      api.get("/templates", async () => ({
        templates: [...opts.templates.values()].map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          kind: t.kind,
          uiPort: t.uiPort,
          limits: t.limits,
        })),
      }));

      api.post("/workspaces/:id/start", async (req, reply) => {
        const params = Params.safeParse(req.params);
        const body = StartBody.safeParse(req.body);
        if (!params.success || !body.success) {
          return reply.code(400).send({ error: "invalid_request" });
        }
        const template = opts.templates.get(body.data.template);
        if (!template) return reply.code(404).send({ error: "unknown_template" });
        if (opts.homeStorage === "luks" && !body.data.homeKey) {
          return reply.code(400).send({ error: "home_key_required" });
        }
        const result = await opts.service.start({
          workspaceId: params.data.id,
          ownerId: body.data.ownerId,
          template,
          limits: body.data.limits,
          homeKey: body.data.homeKey ? Buffer.from(body.data.homeKey, "base64") : undefined,
          secrets: body.data.secrets,
        });
        return reply.code(200).send(result);
      });

      api.post("/workspaces/:id/stop", async (req, reply) => {
        const params = Params.safeParse(req.params);
        if (!params.success) return reply.code(400).send({ error: "invalid_request" });
        await opts.service.stop(params.data.id);
        return reply.code(204).send();
      });

      api.post("/homes/:ownerId/burn", async (req, reply) => {
        const owner = OwnerId.safeParse((req.params as { ownerId?: string }).ownerId);
        const body = z
          .object({ fullPasses: z.number().int().min(0).max(3).default(0) })
          .safeParse(req.body ?? {});
        if (!owner.success || !body.success)
          return reply.code(400).send({ error: "invalid_request" });
        try {
          return await opts.service.burnHome(owner.data, body.data.fullPasses);
        } catch (err) {
          if (err instanceof BusyError)
            return reply.code(409).send({ error: "workspaces_running" });
          throw err;
        }
      });

      api.get("/workspaces/:id", async (req, reply) => {
        const params = Params.safeParse(req.params);
        if (!params.success) return reply.code(400).send({ error: "invalid_request" });
        return { workspaceId: params.data.id, state: await opts.service.status(params.data.id) };
      });
    },
    { prefix: "/v1" },
  );

  // Never leak internals (paths, Docker errors) to the caller.
  app.setErrorHandler((err, _req, reply) => {
    app.log.error(err);
    const code = (err as { statusCode?: number }).statusCode;
    const status = code && code < 500 ? code : 500;
    return reply.code(status).send({ error: status === 500 ? "internal_error" : "bad_request" });
  });

  return app;
}
