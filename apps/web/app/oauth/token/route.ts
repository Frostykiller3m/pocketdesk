import { clientIp } from "@/lib/http/rate-limit";
import {
  json,
  oauthErrorResponse,
  oauthService,
  preflight,
  readForm,
  tokenLimiter,
} from "@/lib/oauth/env";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export async function POST(req: Request) {
  if (!tokenLimiter.take(`ip:${clientIp(req) ?? "?"}`))
    return json(429, { error: "slow_down", error_description: "Too many token requests" });
  try {
    return json(200, await oauthService().token(await readForm(req)));
  } catch (err) {
    return oauthErrorResponse(err);
  }
}
