import { auth } from "../auth";
import type { ApiDeps } from "./api";

export const appDeps: ApiDeps = {
  getUserId: async () => (await auth())?.user?.id,
  publicUrl: process.env.PUBLIC_URL ?? process.env.AUTH_URL,
};
