import { json, oauthService, preflight, readForm } from "@/lib/oauth/env";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

/** RFC 7009: always 200, even for unknown tokens. */
export async function POST(req: Request) {
  await oauthService().revokeToken((await readForm(req)).token);
  return json(200, {});
}
