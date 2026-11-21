import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { oauthService } from "@/lib/oauth/env";
import { OAuthError, SCOPES, type AuthorizeParams, type ValidAuthorize } from "@/lib/oauth/oauth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connect an AI app · Pocketdesk" };

const FIELDS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "scope",
  "state",
  "resource",
] as const;

export default async function AuthorizePage({ searchParams }: { searchParams: AuthorizeParams }) {
  let v: ValidAuthorize;
  try {
    v = await oauthService().validateAuthorize(searchParams);
  } catch (err) {
    if (err instanceof OAuthError && err.redirectable && searchParams.redirect_uri)
      redirect(
        oauthService().errorRedirect(
          { redirectUri: searchParams.redirect_uri, state: searchParams.state },
          err,
        ),
      );
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-8">
        <h1 className="text-2xl font-semibold">Can&apos;t connect this app</h1>
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-900">
          {(err as Error).message}
        </p>
      </main>
    );
  }
  const session = await auth();
  if (!session) {
    const here = `/oauth/authorize?${new URLSearchParams(searchParams as Record<string, string>).toString()}`;
    redirect(`/login?next=${encodeURIComponent(here)}`);
  }
  const target = (() => {
    try {
      const u = new URL(v.redirectUri);
      return u.protocol === "http:" || u.protocol === "https:"
        ? u.host
        : u.protocol.replace(/:$/, "") + " app";
    } catch {
      return v.redirectUri;
    }
  })();
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 p-8">
      <h1 className="text-2xl font-semibold">Connect {v.client.name}?</h1>
      {session.lab ? (
        <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">
          You&apos;re in Lab mode on a shared computer. Connect AI apps from your own device.
        </p>
      ) : (
        <>
          <p className="text-sm text-zinc-700">
            <b>{v.client.name}</b> (sends you back to <b>{target}</b>) wants to use your Pocketdesk
            account <b>{session.user.email ?? session.user.name}</b> to:
          </p>
          <ul className="list-disc pl-5 text-sm">
            {v.scopes.map((s) => (
              <li key={s}>{SCOPES[s]}</li>
            ))}
          </ul>
          <p className="text-xs text-zinc-500">
            It never sees your vault secrets. Every call is logged, and you can disconnect it any
            time from the dashboard (Connected AI apps).
          </p>
          <form method="post" action="/oauth/authorize/decision" className="flex gap-2">
            {FIELDS.map((f) =>
              searchParams[f] !== undefined ? (
                <input key={f} type="hidden" name={f} value={searchParams[f]} />
              ) : null,
            )}
            <button
              name="decision"
              value="approve"
              className="rounded-md bg-zinc-900 px-4 py-2 text-white"
            >
              Allow
            </button>
            <button
              name="decision"
              value="deny"
              className="rounded-md border border-zinc-300 px-4 py-2"
            >
              Deny
            </button>
          </form>
        </>
      )}
    </main>
  );
}
