/* eslint-disable no-console -- CLI test script */
// MCP + OAuth end to end against a running web app:
// discovery (401 + resource metadata) -> dynamic client registration -> consent (as a signed-in
// user) -> code + PKCE -> tokens -> MCP initialize / tools over Streamable HTTP -> revoke.
// Usage: BASE_URL=http://localhost:3000 DATABASE_URL=... node test/e2e-mcp.mjs
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const web = new URL("../apps/web/", import.meta.url).pathname;
const load = (m) => import(require.resolve(m, { paths: [web] }));
const { default: postgres } = await load("postgres");
const { Client } = await load("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = await load(
  "@modelcontextprotocol/sdk/client/streamableHttp.js",
);

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const sql = postgres(process.env.DATABASE_URL, { max: 1 });
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failed++;
};

const uid = `u-mcp-${randomBytes(4).toString("hex")}`;
const session = randomBytes(16).toString("hex");
await sql`insert into "user" (id, email) values (${uid}, ${`${uid}@example.com`})`;
await sql`insert into session ("sessionToken", "userId", expires) values (${session}, ${uid}, now() + interval '1 hour')`;
await sql`insert into workspace (id, owner_id, name, template, status) values (${`${uid}-ws`}, ${uid}, 'Thesis', 'python-ds', 'stopped')`;
const cookie = `authjs.session-token=${session}`;

try {
  // 1. Discovery
  const unauth = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  });
  const www = unauth.headers.get("www-authenticate") ?? "";
  check(
    "401 without a token, pointing at resource metadata",
    unauth.status === 401 && www.includes("resource_metadata="),
    `${unauth.status} ${www}`,
  );
  const prm = await (await fetch(www.match(/resource_metadata="([^"]+)"/)[1])).json();
  check(
    "protected resource metadata",
    prm.resource === `${BASE}/mcp` && prm.authorization_servers[0] === BASE,
  );
  const as = await (await fetch(`${BASE}/.well-known/oauth-authorization-server`)).json();
  check(
    "authorization server metadata (S256)",
    as.code_challenge_methods_supported.includes("S256"),
  );

  // 2. Dynamic client registration
  const redirect = "http://127.0.0.1:47123/callback";
  const reg = await (
    await fetch(as.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "E2E Agent",
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
      }),
    })
  ).json();
  check("client registered", typeof reg.client_id === "string", JSON.stringify(reg));

  // 3. Consent as the signed-in user
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const params = new URLSearchParams({
    response_type: "code",
    client_id: reg.client_id,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st8",
    scope: "workspaces:read workspaces:act",
    resource: `${BASE}/mcp`,
  });
  const page = await (
    await fetch(`${as.authorization_endpoint}?${params}`, { headers: { cookie } })
  ).text();
  check(
    "consent page names the app",
    page.includes("Connect <!-- -->E2E Agent") || page.includes("E2E Agent"),
  );
  const noLogin = await fetch(`${as.authorization_endpoint}?${params}`, { redirect: "manual" });
  check(
    "consent needs sign-in",
    [302, 303, 307].includes(noLogin.status) &&
      (noLogin.headers.get("location") ?? "").includes("/login?next="),
  );
  const crossSite = await fetch(`${BASE}/oauth/authorize/decision`, {
    method: "POST",
    redirect: "manual",
    headers: {
      cookie,
      "content-type": "application/x-www-form-urlencoded",
      "sec-fetch-site": "cross-site",
    },
    body: `${params}&decision=approve`,
  });
  check("cross-site consent refused", crossSite.status === 403);
  const decision = await fetch(`${BASE}/oauth/authorize/decision`, {
    method: "POST",
    redirect: "manual",
    headers: {
      cookie,
      "content-type": "application/x-www-form-urlencoded",
      "sec-fetch-site": "same-origin",
    },
    body: `${params}&decision=approve`,
  });
  const loc = new URL(decision.headers.get("location") ?? "http://x/");
  check(
    "approve redirects back with code + state + iss",
    decision.status === 303 &&
      loc.searchParams.get("code") &&
      loc.searchParams.get("state") === "st8" &&
      loc.searchParams.get("iss") === BASE,
    decision.headers.get("location"),
  );

  // 4. Tokens
  const tokRes = await fetch(as.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: loc.searchParams.get("code"),
      code_verifier: verifier,
      client_id: reg.client_id,
      redirect_uri: redirect,
      resource: `${BASE}/mcp`,
    }),
  });
  const tok = await tokRes.json();
  check(
    "token endpoint issues bearer + refresh",
    tokRes.status === 200 && tok.access_token && tok.refresh_token,
    JSON.stringify(tok),
  );
  check("token response is no-store", tokRes.headers.get("cache-control")?.includes("no-store"));

  // 5. MCP over Streamable HTTP with the SDK client
  const client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${tok.access_token}` } },
    }),
  );
  check("initialize: server is pocketdesk", client.getServerVersion()?.name === "pocketdesk");
  const tools = (await client.listTools()).tools.map((t) => t.name);
  check("tools listed", tools.includes("list_workspaces"), tools.join(","));
  const res = await client.callTool({ name: "list_workspaces", arguments: {} });
  check(
    "list_workspaces returns the user's workspace",
    JSON.stringify(res.structuredContent).includes("Thesis"),
    JSON.stringify(res),
  );
  const [audit] =
    await sql`select count(*)::int as n from audit_log where user_id = ${uid} and action = 'mcp.call'`;
  check("tool call audited", audit.n >= 1);

  // Another user's token can't ride this session.
  const sid = client.transport.sessionId;
  const other = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      authorization: "Bearer pda_nope",
      "mcp-session-id": sid,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" }),
  });
  check("bad token on a live session -> 401", other.status === 401);

  // Optional: the official MCP Inspector (CLI mode) connects with the same token.
  if (process.env.INSPECTOR === "1") {
    // Async, not execFileSync: blocking the event loop while npx downloads and runs lets the
    // server's keep-alive close our pooled socket unnoticed, and the next fetch then reuses it
    // ("other side closed").
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { stdout: out } = await promisify(execFile)(
      "npx",
      [
        "-y",
        "@modelcontextprotocol/inspector@latest",
        "--cli",
        `${BASE}/mcp`,
        "--transport",
        "http",
        "--header",
        `Authorization: Bearer ${tok.access_token}`,
        "--method",
        "tools/list",
      ],
      { encoding: "utf8", timeout: 120_000 },
    );
    check("MCP Inspector lists the tools", out.includes("list_workspaces"), out.slice(0, 300));
  }

  const conns = await (await fetch(`${BASE}/api/connections`, { headers: { cookie } })).json();
  check(
    "dashboard lists the connection",
    conns.connections?.some((c) => c.clientName === "E2E Agent"),
    JSON.stringify(conns),
  );

  // 6. Revoke -> the next call fails
  await fetch(as.revocation_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: tok.refresh_token }),
  });
  const after = await client.callTool({ name: "list_workspaces", arguments: {} }).then(
    () => "ok",
    (e) => String(e),
  );
  check("revoked token stops working", after !== "ok", after);
  await client.close().catch(() => undefined);
} finally {
  await sql`delete from "user" where id = ${uid}`;
  await sql.end();
}
console.log(failed ? `${failed} check(s) failed` : "all MCP checks passed");
process.exit(failed ? 1 : 0);
