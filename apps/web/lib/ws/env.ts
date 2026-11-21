import { getDb } from "../db/client";
import { AccessChecker } from "./access";
import type { WsEnv } from "./handlers";

export function wsEnv(): WsEnv {
  return {
    secret: process.env.AUTH_SECRET ?? "",
    workspaceUrl: process.env.WORKSPACE_URL ?? "https://ws.pocketdesk.localhost",
  };
}

let checker: AccessChecker | undefined;
export function accessChecker(): AccessChecker {
  checker ??= new AccessChecker(getDb());
  return checker;
}
