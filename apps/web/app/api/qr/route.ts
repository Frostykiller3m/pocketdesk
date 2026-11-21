import { isSameOrigin } from "@/lib/http/api";
import { clientIp } from "@/lib/http/rate-limit";
import { describeDevice, QR_TTL_MS } from "@/lib/auth/qr";
import {
  createLimiter,
  pollCookie,
  publicUrl,
  qrErrorResponse,
  qrService,
} from "@/lib/auth/qr-env";

export const dynamic = "force-dynamic";

/** Lab computer (signed out): start a QR sign-in. */
export async function POST(req: Request) {
  if (!isSameOrigin(req, publicUrl()))
    return Response.json({ error: "cross_origin" }, { status: 403 });
  const ip = clientIp(req);
  if (!createLimiter.take(`ip:${ip ?? "?"}`))
    return Response.json(
      { error: "rate_limited", message: "Too many codes. Wait a minute." },
      { status: 429 },
    );
  try {
    const r = await qrService().create(describeDevice(req.headers.get("user-agent"), ip));
    const approveUrl = new URL("/qr/approve", publicUrl());
    approveUrl.searchParams.set("r", r.id);
    return Response.json(
      {
        id: r.id,
        code: r.code,
        expiresAt: r.expiresAt.toISOString(),
        approveUrl: approveUrl.toString(),
      },
      {
        headers: {
          "Set-Cookie": pollCookie(r.pollSecret, QR_TTL_MS / 1000),
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (err) {
    return qrErrorResponse(err);
  }
}
