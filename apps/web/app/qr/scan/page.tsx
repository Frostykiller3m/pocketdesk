import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { Scanner } from "./scanner";

export const dynamic = "force-dynamic";
export const metadata = { title: "Scan to sign in · Pocketdesk" };

export default async function ScanPage() {
  const session = await auth();
  if (!session) redirect("/login?next=/qr/scan");
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col gap-6 p-8">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Scan to sign in</h1>
        <a href="/dashboard" className="text-sm underline">
          Back
        </a>
      </header>
      <Scanner origin={process.env.PUBLIC_URL ?? process.env.AUTH_URL ?? ""} />
    </main>
  );
}
