import { z } from "zod";

/** Lifecycle states a workspace can be in. */
export const WorkspaceStatus = z.enum([
  "creating",
  "stopped",
  "starting",
  "running",
  "stopping",
  "burning",
  "error",
]);
export type WorkspaceStatus = z.infer<typeof WorkspaceStatus>;

/** Workspace ids are used in URL paths (/ws/<id>/), so keep them URL-safe. */
export const WorkspaceId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{2,39}$/, "lowercase letters, digits and dashes, 3-40 chars");

export const ResourceLimits = z.object({
  cpus: z.number().positive().max(16).default(2),
  memoryMb: z.number().int().min(256).max(65536).default(4096),
  diskGb: z.number().int().min(1).max(500).default(10),
});
export type ResourceLimits = z.infer<typeof ResourceLimits>;

/** The pocketdesk.json manifest that sits next to each template's Dockerfile. */
export const TemplateManifest = z.object({
  name: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  description: z.string().min(1),
  kind: z.enum(["code", "desktop"]),
  /** Port of the browser UI inside the container (code-server or KasmVNC). */
  uiPort: z.number().int().min(1).max(65535),
  /** Extra app ports the user may preview. */
  ports: z.array(z.number().int().min(1).max(65535)).default([]),
  startCommand: z.array(z.string()).min(1),
  /**
   * Extra arguments in Lab mode (shared computers): e.g. code-server's --disable-file-downloads
   * and --disable-file-uploads, or the KasmVNC flags that turn off clipboard and downloads.
   */
  labArgs: z.array(z.string()).default([]),
  limits: ResourceLimits.default({}),
  /**
   * RAM-backed scratch space. The root filesystem is read-only; /tmp, /var/tmp and /run are tmpfs
   * (counted against the memory limit), so nothing outside the home folder touches disk.
   */
  tmpMb: z.number().int().min(16).max(16384).default(512),
  /**
   * Extra disk-backed scratch (e.g. big datasets) mounted at /scratch, encrypted with a throwaway
   * key and destroyed when the workspace stops. 0 = none.
   */
  scratchGb: z.number().int().min(0).max(200).default(0),
});
export type TemplateManifest = z.infer<typeof TemplateManifest>;

export const HealthResponse = z.object({
  status: z.literal("ok"),
  service: z.string(),
  version: z.string(),
  time: z.string().datetime(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;
