import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { QrLogin } from "./qr-login";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in with your phone · Pocketdesk" };

export default async function QrLoginPage() {
  if (await auth()) redirect("/dashboard");
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 p-8">
      <div>
        <h1 className="text-2xl font-semibold">Sign in with your phone</h1>
        <p className="mt-1 text-sm text-zinc-600">
          Open Pocketdesk on your phone, tap <b>Scan to sign in</b>, and point it at this code. This
          computer gets a Lab-mode session: nothing is remembered after you sign out or close the
          browser. Tip: a Guest or InPrivate window doesn&apos;t keep history either.
        </p>
      </div>
      <QrLogin />
      <a href="/login" className="text-sm underline">
        Use another sign-in method
      </a>
    </main>
  );
}
