import { auth } from "@/lib/auth";
import { normalizeCode } from "@/lib/auth/qr";
import { lookupLimiter, qrErrorResponse, qrService } from "@/lib/auth/qr-env";

export const dynamic = "force-dynamic";

/** Phone (signed in): what does this QR / code want to sign in? */
export async function GET(req: Request) {
  const session = await auth();
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });
  if (session.lab)
    return Response.json(
      { error: "lab", message: "Approve from your own phone, not a lab computer." },
      { status: 403 },
    );
  if (!lookupLimiter.take(`u:${session.user.id}`))
    return Response.json({ error: "rate_limited" }, { status: 429 });
  const q = new URL(req.url).searchParams;
  const id = q.get("r") ?? undefined;
  const code = q.get("code") ? normalizeCode(q.get("code")!) : undefined;
  if (!id && !code)
    return Response.json(
      { error: "invalid", message: "Enter the 8-character code" },
      { status: 400 },
    );
  try {
    const d = await qrService().describe(id ? { id } : { code: code! });
    return Response.json(
      { ...d, createdAt: d.createdAt.toISOString() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return qrErrorResponse(err);
  }
}
