import { z } from "zod";
import { auth } from "@/lib/auth";
import { normalizeCode } from "@/lib/auth/qr";
import { lookupLimiter, publicUrl, qrErrorResponse, qrService } from "@/lib/auth/qr-env";
import { isSameOrigin } from "@/lib/http/api";

export const dynamic = "force-dynamic";

const Body = z.object({
  r: z.string().max(64).optional(),
  code: z.string().max(16).optional(),
  approve: z.boolean(),
});

/** Phone (signed in, not Lab mode): approve or deny a QR sign-in. */
export async function POST(req: Request) {
  if (!isSameOrigin(req, publicUrl()))
    return Response.json({ error: "cross_origin" }, { status: 403 });
  const session = await auth();
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });
  if (session.lab)
    return Response.json(
      { error: "lab", message: "Approve from your own phone, not a lab computer." },
      { status: 403 },
    );
  if (!lookupLimiter.take(`u:${session.user.id}`))
    return Response.json({ error: "rate_limited" }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  const code = parsed.data?.code ? normalizeCode(parsed.data.code) : null;
  if (!parsed.success || (!parsed.data.r && !code))
    return Response.json({ error: "invalid", message: "Invalid request" }, { status: 400 });
  try {
    await qrService().decide(
      session.user.id,
      parsed.data.r ? { id: parsed.data.r } : { code: code! },
      parsed.data.approve,
    );
    return Response.json({ ok: true });
  } catch (err) {
    return qrErrorResponse(err);
  }
}
