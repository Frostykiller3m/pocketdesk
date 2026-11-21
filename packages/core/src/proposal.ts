import { z } from "zod";

/** What Claude proposes for a repo, and what the user approves (possibly edited). */
export const EnvironmentConfig = z.object({
  template: z.string().regex(/^[a-z0-9-]+$/),
  aptPackages: z
    .array(z.string().regex(/^[a-z0-9][a-z0-9+.-]{0,62}$/))
    .max(50)
    .default([]),
  setupCommands: z.array(z.string().min(1).max(500)).max(30).default([]),
  ports: z.array(z.number().int().min(1024).max(65535)).max(10).default([]),
  startCommand: z.string().max(500).optional(),
  envVarsNeeded: z
    .array(z.string().regex(/^[A-Z_][A-Z0-9_]{0,63}$/))
    .max(20)
    .default([]),
  notes: z.string().max(2000).default(""),
});
export type EnvironmentConfig = z.infer<typeof EnvironmentConfig>;
