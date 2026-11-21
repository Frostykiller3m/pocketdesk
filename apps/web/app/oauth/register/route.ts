import { clientIp } from "@/lib/http/rate-limit";
import {
  json,
  oauthErrorResponse,
  oauthService,
  preflight,
  registerLimiter,
} from "@/lib/oauth/env";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

/** RFC 7591 dynamic client registration (public clients only). */
export async function POST(req: Request) {
  if (!registerLimiter.take(`ip:${clientIp(req) ?? "?"}`))
    return json(429, { error: "slow_down", error_description: "Too many registrations" });
  try {
    return json(201, await oauthService().register(await req.json().catch(() => null)));
  } catch (err) {
    return oauthErrorResponse(err);
  }
}
