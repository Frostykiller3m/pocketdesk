import { auth } from "@/lib/auth";
import { getDb } from "@/lib/db/client";
import { handleOpen } from "@/lib/ws/handlers";
import { wsEnv } from "@/lib/ws/env";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const session = await auth();
  return handleOpen(getDb(), wsEnv(), session?.user?.id, params.id, session?.lab === true);
}
