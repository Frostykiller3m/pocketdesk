import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { PRODUCT_NAME } from "@pocketdesk/core";
import { auth, signIn } from "@/lib/auth";
import { emailSignInEnabled } from "@/lib/auth/email";
import { LAB_WANT_COOKIE } from "@/lib/auth/lab-session";
import { secureCookies } from "@/lib/auth/qr-env";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: { sent?: string; error?: string; next?: string; bye?: string };
}) {
  // Only same-site paths for the post-login redirect (no open redirects).
  const next =
    searchParams.next?.startsWith("/") && !searchParams.next.startsWith("//")
      ? searchParams.next
      : "/dashboard";
  if (await auth()) redirect(next);

  const githubEnabled = Boolean(process.env.GITHUB_ID && process.env.GITHUB_SECRET);
  const emailEnabled = emailSignInEnabled();

  /** "Shared computer" ticked: sign in normally, then /api/lab/convert swaps in a Lab session. */
  function redirectTarget(formData: FormData): string {
    if (formData.get("lab") !== "on") return next;
    cookies().set(LAB_WANT_COOKIE, "1", {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 15 * 60,
      secure: secureCookies(),
    });
    return `/api/lab/convert?next=${encodeURIComponent(next)}`;
  }

  async function signInWithGitHub(formData: FormData) {
    "use server";
    await signIn("github", { redirectTo: redirectTarget(formData) });
  }

  async function signInWithEmail(formData: FormData) {
    "use server";
    const email = String(formData.get("email") ?? "").trim();
    await signIn("email", { email, redirectTo: redirectTarget(formData) });
  }

  const labBox = (
    <label className="flex items-center gap-2 text-sm text-zinc-700">
      <input type="checkbox" name="lab" />
      Shared computer (Lab mode: forget everything when I sign out)
    </label>
  );

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 p-8">
      <div>
        <h1 className="text-2xl font-semibold">Sign in to {PRODUCT_NAME}</h1>
        <p className="mt-1 text-sm text-zinc-600">
          On a shared computer?{" "}
          <a href="/login/qr" className="underline">
            Sign in with your phone
          </a>{" "}
          instead: nothing is remembered here afterwards.
        </p>
      </div>

      {searchParams.bye && (
        <p role="status" className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-900">
          Signed out. This browser&apos;s Pocketdesk data was wiped and your Lab-mode workspaces are
          stopping.
        </p>
      )}
      {searchParams.sent && (
        <p role="status" className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-900">
          Check your email for a sign-in link. In dev, it is printed in the server console.
        </p>
      )}
      {searchParams.error && (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-900">
          Sign-in failed. Please try again.
        </p>
      )}

      {githubEnabled && (
        <form action={signInWithGitHub}>
          <button className="w-full rounded-md bg-zinc-900 px-4 py-2 text-white hover:bg-zinc-700">
            Continue with GitHub
          </button>
          <div className="mt-2">{labBox}</div>
        </form>
      )}

      {emailEnabled && (
        <form action={signInWithEmail} className="flex flex-col gap-2">
          <label htmlFor="email" className="text-sm font-medium">
            Email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="email"
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
          <button className="rounded-md border border-zinc-300 px-4 py-2 hover:bg-zinc-100">
            Email me a sign-in link
          </button>
          {labBox}
        </form>
      )}

      {!githubEnabled && !emailEnabled && (
        <p className="text-sm text-red-700">
          No sign-in method is configured. Set GITHUB_ID and GITHUB_SECRET.
        </p>
      )}
    </main>
  );
}
