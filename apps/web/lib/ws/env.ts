import { getDb } from "../db/client";
import { AccessChecker } from "./access";
import type { WsEnv } from "./handlers";

let ports: { at: number; map: Map<string, number> } | undefined;
/** Template UI ports from the worker, cached for a minute. */
async function uiPortFor(template: string): Promise<number | undefined> {
  if (!ports || Date.now() - ports.at > 60_000) {
    const { workerClient } = await import("../workspaces/env");
    const list = await workerClient().templates();
    ports = { at: Date.now(), map: new Map(list.map((t) => [t.name, t.uiPort])) };
  }
  return ports.map.get(template);
}

export function wsEnv(): WsEnv {
  return {
    secret: process.env.AUTH_SECRET ?? "",
    workspaceUrl: process.env.WORKSPACE_URL ?? "https://ws.pocketdesk.localhost",
    uiPortFor,
  };
}

let checker: AccessChecker | undefined;
export function accessChecker(): AccessChecker {
  checker ??= new AccessChecker(getDb());
  return checker;
}
