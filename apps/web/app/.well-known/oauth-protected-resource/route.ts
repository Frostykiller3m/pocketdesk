import { json, oauthService, preflight } from "@/lib/oauth/env";

export const dynamic = "force-dynamic";
export const GET = () =>
  json(200, oauthService().protectedResourceMetadata(), { "Cache-Control": "public, max-age=300" });
export const OPTIONS = preflight;
