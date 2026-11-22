/**
 * Where a Lab-mode sign-out lands. Plain HTML with no scripts, styles inline and `no-store`, so
 * after the wipe the browser fetches, runs and caches nothing more from this site.
 */
export const dynamic = "force-static";

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>Signed out</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#18181b;background:#fafafa}
p{color:#52525b}a{color:#18181b}</style></head><body>
<h1>Signed out</h1>
<p>Pocketdesk's data was wiped from this browser and your Lab-mode workspaces are stopping.
You can close this window.</p>
<p><a href="/login">Sign in again</a></p>
</body></html>`;

export function GET() {
  return new Response(HTML, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}
