import { appDeps } from "@/lib/http/deps";
import { burnService } from "@/lib/workspaces/env";
import { ServiceError } from "@/lib/workspaces/service";

export const dynamic = "force-dynamic";

/** Download a wipe certificate as a JSON file (body + sha256 + server signature). */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const userId = await appDeps.getUserId();
  if (!userId) return Response.json({ error: "unauthenticated" }, { status: 401 });
  try {
    const c = await burnService().get(userId, params.id);
    const file = {
      certificate: c.body,
      sha256: c.sha256,
      signature: c.signature,
      issuedAt: c.createdAt.toISOString(),
    };
    return new Response(JSON.stringify(file, null, 2), {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="pocketdesk-wipe-${c.id}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof ServiceError) return Response.json({ error: err.code }, { status: 404 });
    throw err;
  }
}
