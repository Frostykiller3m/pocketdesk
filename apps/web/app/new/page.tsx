import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { sharedRepoUrl } from "@/lib/repo/share";
import { NewFromRepo } from "./new-from-repo";

export const dynamic = "force-dynamic";

export default async function NewPage({
  searchParams,
}: {
  searchParams: { repo?: string; text?: string };
}) {
  if (!(await auth())) redirect("/login");
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 p-8">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">New workspace from a GitHub repo</h1>
        <a href="/dashboard" className="text-sm underline">
          Back to dashboard
        </a>
      </header>
      <NewFromRepo initialUrl={sharedRepoUrl(searchParams)} />
    </main>
  );
}
