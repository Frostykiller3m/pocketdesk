import { auth } from "@/lib/auth";
import { Approve } from "./approve";

export const dynamic = "force-dynamic";
export const metadata = { title: "Approve sign-in · Pocketdesk" };

export default async function ApprovePage({
  searchParams,
}: {
  searchParams: { r?: string; code?: string };
}) {
  const session = await auth();
  const next = `/qr/approve?${new URLSearchParams(searchParams as Record<string, string>).toString()}`;
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 p-8">
      <h1 className="text-2xl font-semibold">Approve a sign-in</h1>
      {!session ? (
        <p className="text-sm">
          Sign in on this phone first, then scan again.{" "}
          <a className="underline" href={`/login?next=${encodeURIComponent(next)}`}>
            Sign in
          </a>
        </p>
      ) : session.lab ? (
        <p className="text-sm" role="alert">
          This is a Lab-mode session. Approve sign-ins from your own phone.
        </p>
      ) : (
        <Approve
          r={searchParams.r}
          code={searchParams.code}
          email={session.user.email ?? session.user.name ?? ""}
        />
      )}
    </main>
  );
}
