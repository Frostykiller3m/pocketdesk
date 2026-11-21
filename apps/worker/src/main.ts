import { Warmer } from "./workspaces/warmer.js";
import { fileURLToPath } from "node:url";
import { buildServer } from "./server.js";
import { LuksHomeStore, VolumeHomeStore, type HomeStore } from "./storage/home-store.js";
import { makeRunner } from "./storage/runner.js";
import { LuksScratchStore } from "./storage/scratch-store.js";
import { ResticBackupStore } from "./storage/backup-store.js";
import { DockerRuntime } from "./workspaces/runtime.js";
import { ImageBuilder } from "./workspaces/image-builder.js";
import { WorkspaceService } from "./workspaces/service.js";
import { SetupRunner } from "./workspaces/setup-runner.js";
import { loadTemplates } from "./workspaces/templates.js";

const port = Number(process.env.PORT ?? 4000);
const host = process.env.HOST ?? "0.0.0.0";
const templatesDir =
  process.env.TEMPLATES_DIR ?? fileURLToPath(new URL("../../../templates", import.meta.url));

const templates = await loadTemplates(templatesDir);
const docker = new DockerRuntime();
const homeStorage = process.env.HOME_STORAGE === "luks" ? "luks" : "volume";
const runner = makeRunner({ sudo: process.env.HOME_STORE_SUDO === "1" });
// Backups (LUKS homes only): BACKUP_REPO=/path or s3:https://host/bucket (+ AWS_* env).
const backups =
  homeStorage === "luks" && process.env.BACKUP_REPO
    ? new ResticBackupStore(
        runner,
        process.env.BACKUP_REPO,
        Buffer.from(process.env.BACKUP_PASSWORD ?? ""),
      )
    : undefined;
const homes: HomeStore =
  homeStorage === "luks"
    ? new LuksHomeStore(runner, process.env.HOME_STORE_DIR, { backups })
    : new VolumeHomeStore(
        (name, owner) => docker.ensureVolume(name, owner),
        (name) => docker.removeVolume(name),
      );
// Encrypted per-session scratch needs LUKS too.
const scratch =
  homeStorage === "luks" ? new LuksScratchStore(runner, process.env.HOME_STORE_DIR) : undefined;
const service = new WorkspaceService(docker, homes, {
  imagePrefix: process.env.IMAGE_PREFIX ?? "pocketdesk",
  imageTag: process.env.IMAGE_TAG ?? "latest",
  edgeContainer: process.env.EDGE_CONTAINER || undefined,
  scratch,
});

// Warm images on start and every WARM_INTERVAL_MINUTES (default 30, 0 = off).
const warmMinutes = Number(process.env.WARM_INTERVAL_MINUTES ?? 30);
const warmer = new Warmer(docker, templates, {
  imagePrefix: process.env.IMAGE_PREFIX ?? "pocketdesk",
  imageTag: process.env.IMAGE_TAG ?? "latest",
});
if (warmMinutes > 0) warmer.start(warmMinutes * 60_000);

const app = buildServer({
  warmer,
  workerToken: process.env.WORKER_TOKEN ?? "",
  service,
  templates,
  homeStorage,
  images: new ImageBuilder(docker, {
    imagePrefix: process.env.IMAGE_PREFIX ?? "pocketdesk",
    imageTag: process.env.IMAGE_TAG ?? "latest",
  }),
  setup: new SetupRunner(docker),
  runtime: docker,
  version: process.env.npm_package_version,
  logger: true,
});

app.log.info(
  { templates: [...templates.keys()], homeStorage, backups: Boolean(backups) },
  "worker ready",
);
if (homeStorage === "volume") {
  app.log.warn("HOME_STORAGE=volume: homes are NOT encrypted at rest (fine for local dev only)");
}

app.listen({ port, host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}
