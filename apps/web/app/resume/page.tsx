import { eq, sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { getDb } from "@/lib/db/client";
import { workspaces } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

/** PWA shortcut "Resume last": open the most recently used workspace, or go to the dashboard. */
export default async function ResumePage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  const [last] = await getDb()
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.ownerId, session.user.id))
    .orderBy(sql`${workspaces.lastUsedAt} desc nulls last`)
    .limit(1);
  redirect(last ? `/dashboard?resume=${last.id}` : "/dashboard");
}
