import { redirect } from "next/navigation";
import { PRODUCT_NAME } from "@pocketdesk/core";
import { auth, signIn } from "@/lib/auth";
import { emailSignInEnabled } from "@/lib/auth/email";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: { sent?: string; error?: string; next?: string };
}) {
  // Only same-site paths for the post-login redirect (no open redirects).
  const next =
    searchParams.next?.startsWith("/") && !searchParams.next.startsWith("//")
      ? searchParams.next
      : "/dashboard";
  if (await auth()) redirect(next);

  const githubEnabled = Boolean(process.env.GITHUB_ID && process.env.GITHUB_SECRET);
  const emailEnabled = emailSignInEnabled();

  async function signInWithGitHub() {
    "use server";
    await signIn("github", { redirectTo: next });
  }

  async function signInWithEmail(formData: FormData) {
    "use server";
    const email = String(formData.get("email") ?? "").trim();
    await signIn("email", { email, redirectTo: next });
  }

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
