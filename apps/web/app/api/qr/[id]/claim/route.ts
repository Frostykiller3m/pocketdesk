import { labCookie, labUiCookie } from "@/lib/auth/lab-session";
import {
  claimLimiter,
  POLL_COOKIE,
  pollCookie,
  publicUrl,
  qrErrorResponse,
  qrService,
  readCookie,
  secureCookies,
} from "@/lib/auth/qr-env";
import { isSameOrigin } from "@/lib/http/api";
import { clientIp } from "@/lib/http/rate-limit";

export const dynamic = "force-dynamic";

/** Lab computer: swap an approved request for a Lab-mode session cookie. Works once. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  if (!isSameOrigin(req, publicUrl()))
    return Response.json({ error: "cross_origin" }, { status: 403 });
  if (!claimLimiter.take(`ip:${clientIp(req) ?? "?"}`))
    return Response.json({ error: "rate_limited" }, { status: 429 });
  try {
    const { sessionToken } = await qrService().claim(params.id, readCookie(req, POLL_COOKIE));
    const headers = new Headers({ "Cache-Control": "no-store" });
    headers.append("Set-Cookie", labCookie(sessionToken, secureCookies()));
    headers.append("Set-Cookie", labUiCookie(secureCookies()));
    headers.append("Set-Cookie", pollCookie("", 0));
    return Response.json({ ok: true, redirect: "/dashboard" }, { headers });
  } catch (err) {
    return qrErrorResponse(err);
  }
}
