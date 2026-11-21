import type { TemplateManifest } from "@pocketdesk/core";
import { APT_NAME, buildDockerfile, buildTag } from "./build.js";
import type { ContainerRuntime } from "./runtime.js";
import { names, type RuntimeOptions } from "./spec.js";

export interface BuildResult {
  image: string | null;
  cached: boolean;
  log: string[];
}

/** Builds (once) the template image + approved apt packages; identical requests share one build. */
export class ImageBuilder {
  private readonly inflight = new Map<string, Promise<BuildResult>>();
  constructor(
    private readonly runtime: ContainerRuntime,
    private readonly opts: Omit<RuntimeOptions, "runtime"> = {},
  ) {}

  build(template: TemplateManifest, packages: string[]): Promise<BuildResult> {
    if (packages.some((p) => !APT_NAME.test(p)))
      return Promise.reject(new Error("invalid package name"));
    if (packages.length === 0) return Promise.resolve({ image: null, cached: true, log: [] });
    const tag = buildTag(this.opts.imagePrefix ?? "pocketdesk", template.name, packages);
    const running = this.inflight.get(tag);
    if (running) return running;
    const job = (async (): Promise<BuildResult> => {
      if (await this.runtime.imageExists(tag)) return { image: tag, cached: true, log: [] };
      const log: string[] = [];
      try {
        await this.runtime.buildImage(
          tag,
          buildDockerfile(names.image(template.name, this.opts), packages),
          (l) => {
            log.push(l);
            if (log.length > 200) log.shift();
          },
        );
      } catch (err) {
        log.push(`! build failed: ${(err as Error).message}`);
        throw Object.assign(new Error("image build failed"), { log });
      }
      return { image: tag, cached: false, log };
    })().finally(() => this.inflight.delete(tag));
    this.inflight.set(tag, job);
    return job;
  }
}
