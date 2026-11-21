import type { TemplateManifest } from "@pocketdesk/core";
import type { ContainerRuntime } from "./runtime.js";
import { names } from "./spec.js";

export interface WarmStatus {
  template: string;
  image: string;
  present: boolean;
  /** How long the throwaway warm-up container took (ms). */
  warmMs?: number;
  error?: string;
  at: string;
}

/**
 * Keeps templates ready to start fast: checks each template image is on the host (no pull or
 * build at start time) and runs a throwaway locked-down container from it so its layers sit in
 * the page cache and gVisor's sandbox is warm. A per-user pre-created container isn't possible:
 * a container's home mount and network are fixed when it's created, and both belong to one user.
 */
export class Warmer {
  private status = new Map<string, WarmStatus>();
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly runtime: ContainerRuntime,
    private readonly templates: Map<string, TemplateManifest>,
    private readonly opts: { imagePrefix?: string; imageTag?: string } = {},
  ) {}

  async warmOnce(): Promise<WarmStatus[]> {
    const gvisor = await this.runtime.hasGvisor().catch(() => false);
    for (const t of this.templates.values()) {
      const image = names.image(t.name, this.opts);
      const s: WarmStatus = {
        template: t.name,
        image,
        present: false,
        at: new Date().toISOString(),
      };
      try {
        s.present = await this.runtime.imageExists(image);
        if (s.present) s.warmMs = await this.runtime.warm(image, ["true"], gvisor);
        else s.error = `image missing: build it (docker build -t ${image} templates/${t.name})`;
      } catch (err) {
        s.error = (err as Error).message.slice(0, 200);
      }
      this.status.set(t.name, s);
    }
    return this.report();
  }

  report(): WarmStatus[] {
    return [...this.status.values()];
  }

  start(intervalMs: number) {
    const tick = () =>
      void this.warmOnce().catch((e: Error) =>
        console.error("[pocketdesk] warm failed:", e.message),
      );
    tick();
    this.timer = setInterval(tick, intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }
}
