import { redirect } from "next/navigation";
import { auth, signOut } from "@/lib/auth";
import { Dashboard } from "./dashboard";
import { ServiceWorkerRegister } from "../sw-register";
import { LabSignOut } from "./lab-sign-out";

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
        {session.lab ? (
          <LabSignOut />
        ) : (
          <form action={doSignOut}>
            <button className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100">
              Sign out everywhere
            </button>
          </form>
        )}
      </header>
      <p className="text-sm text-zinc-600">
        Signed in as {session.user.email ?? session.user.name}
        {session.lab ? " in Lab mode: nothing stays on this computer after you sign out" : ""}.{" "}
        {!session.lab && (
          <a href="/qr/scan" className="underline">
            Scan to sign in on another computer
          </a>
        )}
      </p>
      <Dashboard />
      {/* Only signed-in pages register the worker, so a signed-out lab computer never gets one. */}
      <ServiceWorkerRegister />
    </main>
  );
}
