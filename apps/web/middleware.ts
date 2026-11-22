import { NextResponse, type NextRequest } from "next/server";

/**
 * Lab mode: the app's JS/CSS is normally cached for a year (it's public and content-hashed). On a
 * shared computer even that is a trace (Chrome's compiled-code cache, which a site can't clear,
 * reveals which pages you used), so Lab sessions get it with `no-store`.
 */
export function middleware(req: NextRequest) {
  const res = NextResponse.next();
  // The QR sign-in page is only ever used on shared computers: mark the browser as Lab before
  // any of its scripts load (a UI hint only, never auth).
  if (req.nextUrl.pathname === "/login/qr") {
    res.cookies.set("pd-lab-ui", "1", {
      path: "/",
      sameSite: "lax",
      secure: req.nextUrl.protocol === "https:",
    });
    res.headers.set("Cache-Control", "no-store");
    return res;
  }
  if (req.cookies.has("__Host-pd-lab") || req.cookies.has("pd-lab") || req.cookies.has("pd-lab-ui"))
    res.headers.set("Cache-Control", "no-store");
  return res;
}

export const config = { matcher: ["/_next/static/:path*", "/icons/:path*", "/login/qr"] };
