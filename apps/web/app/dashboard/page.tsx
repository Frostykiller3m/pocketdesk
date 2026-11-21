import { redirect } from "next/navigation";
import { auth, signOut } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const session = await auth();
  if (!session) redirect("/login");

  async function doSignOut() {
    "use server";
    await signOut({ redirectTo: "/login" });
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 p-8">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Your workspaces</h1>
        <form action={doSignOut}>
          <button className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100">
            Sign out everywhere
          </button>
        </form>
      </header>
      <p className="text-sm text-zinc-600">
        Signed in as {session.user.email ?? session.user.name}.
      </p>
      <section className="rounded-lg border border-dashed border-zinc-300 p-8 text-center text-zinc-500">
        No workspaces yet. Starting one arrives in M1-T2.
      </section>
    </main>
  );
}
