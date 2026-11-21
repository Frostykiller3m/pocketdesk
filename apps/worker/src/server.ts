import Fastify, { type FastifyInstance } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  ResourceLimits,
  WorkspaceId,
  type HealthResponse,
  type TemplateManifest,
} from "@pocketdesk/core";
import { capOutput, COLLECT_SCRIPT } from "./workspaces/collect.js";
import { FsError, WorkspaceFiles, WorkspaceShell } from "./workspaces/files.js";
import type { ImageBuilder } from "./workspaces/image-builder.js";
import { isValidSecretName, MAX_SECRET_BYTES, MAX_SECRETS } from "./workspaces/secrets.js";
import type { SetupRunner } from "./workspaces/setup-runner.js";
import { BusyError, type WorkspaceService } from "./workspaces/service.js";

export interface WorkerOptions {
  /** Shared secret the web app sends as `Authorization: Bearer <token>`. */
  workerToken: string;
  service: WorkspaceService;
  templates: Map<string, TemplateManifest>;
  homeStorage?: "volume" | "luks";
  images?: ImageBuilder;
  runtime?: import("./workspaces/runtime.js").ContainerRuntime;
  setup?: SetupRunner;
  warmer?: import("./workspaces/warmer.js").Warmer;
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
  /** An image this worker built for this template (checked again in buildContainerSpec). */
  image: z.string().max(200).optional(),
  /** Started from a Lab-mode session: downloads/uploads/clipboard off where the template can. */
  lab: z.boolean().optional(),
});
const BuildBody = z.object({
  template: z.string().regex(/^[a-z0-9-]+$/),
  aptPackages: z.array(z.string().regex(/^[a-z0-9][a-z0-9+.-]{0,62}$/)).max(50),
});
const SetupBody = z.object({
  repoUrl: z.string().max(300),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  dir: z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/),
  commands: z.array(z.string().min(1).max(500)).max(30),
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
          image: body.data.image,
          lab: body.data.lab,
        });
        opts.setup?.forget(params.data.id);
        return reply.code(200).send(result);
      });

      api.post("/workspaces/:id/stop", async (req, reply) => {
        const params = Params.safeParse(req.params);
        if (!params.success) return reply.code(400).send({ error: "invalid_request" });
        await opts.service.stop(params.data.id);
        return reply.code(204).send();
      });

      api.post("/images/build", async (req, reply) => {
        const body = BuildBody.safeParse(req.body);
        if (!body.success || !opts.images)
          return reply.code(400).send({ error: "invalid_request" });
        const template = opts.templates.get(body.data.template);
        if (!template) return reply.code(404).send({ error: "unknown_template" });
        try {
          return await opts.images.build(template, body.data.aptPackages);
        } catch (err) {
          return reply
            .code(422)
            .send({ error: "build_failed", log: (err as { log?: string[] }).log ?? [] });
        }
      });

      api.post("/workspaces/:id/setup", async (req, reply) => {
        const params = Params.safeParse(req.params);
        const body = SetupBody.safeParse(req.body);
        if (!params.success || !body.success || !opts.setup)
          return reply.code(400).send({ error: "invalid_request" });
        if ((await opts.service.status(params.data.id)) !== "running")
          return reply.code(409).send({ error: "not_running" });
        try {
          return opts.setup.start(params.data.id, body.data);
        } catch (err) {
          return reply.code(409).send({
            error: (err as Error).message.includes("already")
              ? "already_running"
              : "invalid_request",
          });
        }
      });

      api.get("/workspaces/:id/setup", async (req, reply) => {
        const params = Params.safeParse(req.params);
        if (!params.success || !opts.setup)
          return reply.code(400).send({ error: "invalid_request" });
        return opts.setup.get(params.data.id);
      });

      // Session activity for the recap (read-only, capped). Called by web just before stop.
      // ---- Files (MCP tools). Owner-checked, running workspaces only, confined to home. ----
      const files = opts.runtime ? new WorkspaceFiles(opts.runtime) : undefined;
      const FilesBody = z.object({
        ownerId: OwnerId,
        path: z.string().max(4096).default("."),
        maxBytes: z
          .number()
          .int()
          .min(1)
          .max(1024 * 1024)
          .optional(),
        query: z.string().min(1).max(500).optional(),
        glob: z
          .string()
          .max(100)
          .regex(/^[\w.*?\-[\]{},]*$/)
          .optional(),
        limit: z.number().int().min(1).max(1000).optional(),
        contentBase64: z
          .string()
          .max(7 * 1024 * 1024)
          .optional(),
      });
      api.post("/workspaces/:id/files/:op", async (req, reply) => {
        const params = Params.safeParse(req.params);
        const op = (req.params as { op?: string }).op;
        const body = FilesBody.safeParse(req.body);
        if (!params.success || !body.success || !files || !opts.runtime)
          return reply.code(400).send({ error: "invalid_request" });
        const id = params.data.id;
        if ((await opts.runtime.ownerOf(id)) !== body.data.ownerId)
          return reply.code(404).send({ error: "not_found" });
        if ((await opts.service.status(id)) !== "running")
          return reply
            .code(409)
            .send({ error: "not_running", message: "The workspace isn't running" });
        const b = body.data;
        try {
          if (op === "read") return await files.read(id, b.path, b.maxBytes);
          if (op === "list") return await files.list(id, b.path, b.limit);
          if (op === "search" && b.query)
            return await files.search(id, b.query, b.path, b.glob, b.limit);
          if (op === "write" && b.contentBase64 !== undefined)
            return await files.write(id, b.path, Buffer.from(b.contentBase64, "base64"));
          return reply.code(400).send({ error: "invalid_request" });
        } catch (err) {
          if (err instanceof FsError) {
            const status = {
              escape: 403,
              not_found: 404,
              is_dir: 400,
              not_running: 409,
              failed: 500,
            }[err.code];
            return reply.code(status).send({ error: err.code, message: err.message });
          }
          throw err;
        }
      });

      // ---- Agent commands + snapshots (MCP action tools) ----
      const shell = opts.runtime ? new WorkspaceShell(opts.runtime) : undefined;
      const ExecBody = z.object({
        ownerId: OwnerId,
        command: z.string().min(1).max(10_000),
        cwd: z.string().max(4096).default("."),
        timeoutS: z.number().int().min(1).max(600).default(60),
        maxBytes: z
          .number()
          .int()
          .min(1024)
          .max(1024 * 1024)
          .default(64 * 1024),
      });
      const SnapName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
      const SnapBody = z.object({
        ownerId: OwnerId,
        op: z.enum(["create", "list", "restore"]),
        name: SnapName.optional(),
        keep: z.number().int().min(1).max(20).default(5),
      });
      const guard = async (id: string, ownerId: string, reply: import("fastify").FastifyReply) => {
        if (!opts.runtime || !shell) return reply.code(400).send({ error: "invalid_request" });
        if ((await opts.runtime.ownerOf(id)) !== ownerId)
          return reply.code(404).send({ error: "not_found" });
        if ((await opts.service.status(id)) !== "running")
          return reply
            .code(409)
            .send({ error: "not_running", message: "The workspace isn't running" });
        return null;
      };
      const fsError = (err: unknown, reply: import("fastify").FastifyReply) => {
        if (err instanceof FsError) {
          const status = {
            escape: 403,
            not_found: 404,
            is_dir: 400,
            not_running: 409,
            failed: 500,
          }[err.code];
          return reply.code(status).send({ error: err.code, message: err.message });
        }
        throw err;
      };
      api.post("/workspaces/:id/exec", async (req, reply) => {
        const params = Params.safeParse(req.params);
        const body = ExecBody.safeParse(req.body);
        if (!params.success || !body.success)
          return reply.code(400).send({ error: "invalid_request" });
        const blocked = await guard(params.data.id, body.data.ownerId, reply);
        if (blocked) return blocked;
        const b = body.data;
        return shell!
          .exec(params.data.id, b.command, b.cwd, b.timeoutS, b.maxBytes)
          .catch((e) => fsError(e, reply));
      });
      api.post("/workspaces/:id/snapshots", async (req, reply) => {
        const params = Params.safeParse(req.params);
        const body = SnapBody.safeParse(req.body);
        if (!params.success || !body.success)
          return reply.code(400).send({ error: "invalid_request" });
        const blocked = await guard(params.data.id, body.data.ownerId, reply);
        if (blocked) return blocked;
        const { op, name, keep } = body.data;
        try {
          if (op === "list") return { snapshots: await shell!.snapshots(params.data.id) };
          if (!name) return reply.code(400).send({ error: "invalid_request" });
          if (op === "create") return await shell!.snapshot(params.data.id, name, keep);
          return await shell!.restore(params.data.id, name);
        } catch (e) {
          return fsError(e, reply);
        }
      });

      api.get("/warm", async () => ({ templates: opts.warmer?.report() ?? [] }));

      api.post("/workspaces/:id/collect", async (req, reply) => {
        const params = Params.safeParse(req.params);
        if (!params.success || !opts.runtime)
          return reply.code(400).send({ error: "invalid_request" });
        if ((await opts.service.status(params.data.id)) !== "running")
          return reply.code(409).send({ error: "not_running" });
        const lines: string[] = [];
        const code = await opts.runtime.execStream(
          params.data.id,
          ["/bin/sh", "-s"],
          Buffer.from(COLLECT_SCRIPT),
          (l) => {
            if (lines.length < 2000) lines.push(l);
          },
        );
        return { exitCode: code, text: capOutput(lines) };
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
