import { TemplateManifest } from "@pocketdesk/core";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** Loads every templates/<name>/pocketdesk.json and validates it. */
export async function loadTemplates(dir: string): Promise<Map<string, TemplateManifest>> {
  const out = new Map<string, TemplateManifest>();
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const raw = await readFile(join(dir, entry.name, "pocketdesk.json"), "utf8").catch(() => null);
    if (raw === null) continue;
    const manifest = TemplateManifest.parse(JSON.parse(raw));
    if (manifest.name !== entry.name) {
      throw new Error(`Template folder ${entry.name} declares name ${manifest.name}`);
    }
    out.set(manifest.name, manifest);
  }
  return out;
}
