import { createHash } from "node:crypto";
import type { ResourceLimits, TemplateManifest } from "@pocketdesk/core";
import type { HomeMount } from "../storage/home-store.js";

/** Everything the worker needs to know to run one workspace. */
export interface WorkspaceRequest {
  workspaceId: string;
  ownerId: string;
  template: TemplateManifest;
  /** Overrides the template's defaults (already validated by web). */
  limits?: Partial<ResourceLimits>;
  /** Where /home/pocketdesk comes from. Defaults to the owner's named volume. */
  home?: HomeMount;
  /** Host path of this session's encrypted scratch volume, bound at /scratch. */
  scratch?: string;
  /** Prebuilt image (template + approved system packages). Must be one the worker built. */
  image?: string;
  /** Lab mode (started from a shared computer): template labArgs, PD_LAB=1. */
  lab?: boolean;
}

/** Only images built by the worker for this template are accepted as overrides. */
function checkedImage(image: string, template: string, opts: RuntimeOptions): string {
  const prefix = `${opts.imagePrefix ?? "pocketdesk"}-build/${template}:`;
  if (!image.startsWith(prefix) || !/^[0-9a-f]{16}$/.test(image.slice(prefix.length))) {
    throw new Error("refusing an image the worker didn't build for this template");
  }
  return image;
}

export const SCRATCH_DIR = "/scratch";
const SCRATCH_BIND_PATH = /^\/(?:[A-Za-z0-9_.-]+\/)*scratch-mnt\/[a-z0-9][a-z0-9-]{2,39}$/;

function scratchBind(req: WorkspaceRequest): string[] {
  if (!req.scratch) return [];
  if (
    !SCRATCH_BIND_PATH.test(req.scratch) ||
    req.scratch.includes("..") ||
    !req.scratch.endsWith(`/${req.workspaceId}`)
  ) {
    throw new Error("refusing to bind-mount an unexpected scratch path");
  }
  return [`${req.scratch}:${SCRATCH_DIR}:rw`];
}

/** RAM-backed writable paths. tmpfs pages are charged to the container's memory limit. */
function tmpfsMounts(tmpMb: number): Record<string, string> {
  const opts = (size: number, mode = "1777") => `rw,nosuid,nodev,size=${size}m,mode=${mode}`;
  return {
    "/tmp": opts(tmpMb),
    "/var/tmp": opts(Math.max(16, Math.floor(tmpMb / 4))),
    "/run": opts(64, "0755"),
    // Secrets land here after start: RAM only, readable by the workspace user only.
    "/run/pocketdesk": "rw,nosuid,nodev,noexec,size=1m,mode=0700,uid=1000,gid=1000",
  };
}

/** Only these host paths may ever be bind-mounted: an owner's unlocked home under <dir>/mnt/. */
const HOME_BIND_PATH = /^\/(?:[A-Za-z0-9_.-]+\/)*mnt\/[A-Za-z0-9_-]{1,64}$/;

function homeBind(req: WorkspaceRequest): string {
  const home = req.home ?? { kind: "volume", name: names.homeVolume(req.ownerId) };
  if (home.kind === "volume") {
    if (!/^pd-home-[A-Za-z0-9_.-]+$/.test(home.name)) throw new Error("invalid home volume name");
    return `${home.name}:${HOME_DIR}:rw`;
  }
  if (!HOME_BIND_PATH.test(home.path) || home.path.includes("..") || home.path.includes("docker")) {
    throw new Error("refusing to bind-mount an unexpected host path");
  }
  return `${home.path}:${HOME_DIR}:rw`;
}

export interface RuntimeOptions {
  /** Use gVisor when the host has it. */
  runtime?: "runsc" | "runc";
  /** Image name prefix, e.g. "pocketdesk" -> pocketdesk/python-ds:latest */
  imagePrefix?: string;
  imageTag?: string;
}

/** Names derived from ids. Ids are validated by WorkspaceId, so these are safe in Docker names. */
export const names = {
  container: (workspaceId: string) => `pd-ws-${workspaceId}`,
  network: (workspaceId: string) => `pd-net-${workspaceId}`,
  /**
   * Linux bridge interface for the workspace network. Every workspace bridge starts with "pdw" so
   * the host firewall (infra/iptables-workspaces.sh) can match them all with `-i pdw+`.
   * Interface names are max 15 chars: "pdw" + 12 hex.
   */
  bridge: (workspaceId: string) =>
    `pdw${createHash("sha256").update(workspaceId).digest("hex").slice(0, 12)}`,
  homeVolume: (ownerId: string) => `pd-home-${ownerId.replace(/[^a-zA-Z0-9_.-]/g, "")}`,
  image: (template: string, opts: RuntimeOptions = {}) =>
    `${opts.imagePrefix ?? "pocketdesk"}/${template}:${opts.imageTag ?? "latest"}`,
};

export const LABELS = {
  managed: "dev.pocketdesk.managed",
  workspace: "dev.pocketdesk.workspace",
  owner: "dev.pocketdesk.owner",
  template: "dev.pocketdesk.template",
} as const;

export const WORKSPACE_UID = 1000;
export const HOME_DIR = "/home/pocketdesk";
const PIDS_LIMIT = 512;

/**
 * Docker "create container" options for a workspace. Pure function so the security rules can be
 * unit-tested without Docker. Any change here must keep the invariants in spec.test.ts.
 */
export function buildContainerSpec(req: WorkspaceRequest, opts: RuntimeOptions = {}) {
  const limits = { ...req.template.limits, ...req.limits };
  return {
    name: names.container(req.workspaceId),
    Image: req.image
      ? checkedImage(req.image, req.template.name, opts)
      : names.image(req.template.name, opts),
    Cmd: req.lab
      ? [...req.template.startCommand, ...req.template.labArgs]
      : req.template.startCommand,
    User: `${WORKSPACE_UID}:${WORKSPACE_UID}`,
    WorkingDir: HOME_DIR,
    Hostname: req.workspaceId,
    Env: [
      `HOME=${HOME_DIR}`,
      `POCKETDESK_WORKSPACE=${req.workspaceId}`,
      ...(req.lab ? ["PD_LAB=1"] : []),
    ],
    ExposedPorts: Object.fromEntries(
      [req.template.uiPort, ...req.template.ports].map((p) => [`${p}/tcp`, {}]),
    ),
    Labels: {
      [LABELS.managed]: "true",
      [LABELS.workspace]: req.workspaceId,
      [LABELS.owner]: req.ownerId,
      [LABELS.template]: req.template.name,
    },
    HostConfig: {
      Runtime: opts.runtime ?? "runc",
      Privileged: false,
      CapDrop: ["ALL"],
      CapAdd: [] as string[],
      SecurityOpt: ["no-new-privileges:true"],
      // Read-only image + tmpfs: nothing outside /home (and /scratch) is ever written to disk.
      ReadonlyRootfs: true,
      Tmpfs: tmpfsMounts(req.template.tmpMb),
      NetworkMode: names.network(req.workspaceId),
      NanoCpus: Math.round(limits.cpus * 1e9),
      Memory: limits.memoryMb * 1024 * 1024,
      MemorySwap: limits.memoryMb * 1024 * 1024, // no extra swap
      PidsLimit: PIDS_LIMIT,
      Binds: [homeBind(req), ...scratchBind(req)],
      // Nothing else from the host: no Docker socket, no devices, no host namespaces.
      Devices: [],
      IpcMode: "private",
      PidMode: "",
      Ulimits: [{ Name: "core", Soft: 0, Hard: 0 }],
      PortBindings: {}, // reached through Caddy on the Docker network, never published on the host
      RestartPolicy: { Name: "no" },
      AutoRemove: false,
    },
  };
}

export type ContainerSpec = ReturnType<typeof buildContainerSpec>;
