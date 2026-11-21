import { auth } from "@/lib/auth";
import { isSameOrigin } from "@/lib/http/api";
import { issuer, oauthService } from "@/lib/oauth/env";
import { OAuthError, type AuthorizeParams } from "@/lib/oauth/oauth";

export const dynamic = "force-dynamic";

const back = (location: string) =>
  new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });

/** The consent form posts here. Everything is validated again; nothing from the page is trusted. */
export async function POST(req: Request) {
  if (!isSameOrigin(req, issuer()))
    return new Response("Cross-site request refused", { status: 403 });
  const session = await auth();
  if (!session) return back("/login");
  if (session.lab) return new Response("Not in Lab mode", { status: 403 });
  const form = Object.fromEntries(new URLSearchParams(await req.text())) as AuthorizeParams & {
    decision?: string;
  };
  try {
    const v = await oauthService().validateAuthorize(form);
    return back(
      form.decision === "approve"
        ? await oauthService().approve(session.user.id, v)
        : oauthService().deny(v),
    );
  } catch (err) {
    if (err instanceof OAuthError && err.redirectable && form.redirect_uri)
      return back(
        oauthService().errorRedirect({ redirectUri: form.redirect_uri, state: form.state }, err),
      );
    return new Response((err as Error).message, { status: 400 });
  }
}
