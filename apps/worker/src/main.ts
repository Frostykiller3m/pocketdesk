import { fileURLToPath } from "node:url";
import { buildServer } from "./server.js";
import { DockerRuntime } from "./workspaces/runtime.js";
import { WorkspaceService } from "./workspaces/service.js";
import { loadTemplates } from "./workspaces/templates.js";

const port = Number(process.env.PORT ?? 4000);
const host = process.env.HOST ?? "0.0.0.0";
const templatesDir =
  process.env.TEMPLATES_DIR ?? fileURLToPath(new URL("../../../templates", import.meta.url));

const templates = await loadTemplates(templatesDir);
const service = new WorkspaceService(new DockerRuntime(), {
  imagePrefix: process.env.IMAGE_PREFIX ?? "pocketdesk",
  imageTag: process.env.IMAGE_TAG ?? "latest",
  edgeContainer: process.env.EDGE_CONTAINER || undefined,
});

const app = buildServer({
  workerToken: process.env.WORKER_TOKEN ?? "",
  service,
  templates,
  version: process.env.npm_package_version,
  logger: true,
});

app.log.info({ templates: [...templates.keys()] }, "templates loaded");

app.listen({ port, host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}
