import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/client";
import { auditLogs, oauthCodes, oauthTokens, users } from "../db/schema";
import { createTestDb } from "../db/test-db";
import { isAllowedRedirectUri, OAuthService, redirectMatches } from "./oauth";

const ISSUER = "https://pd.example.com";
let db: Db;
let close: () => Promise<void>;
let t: number;
let oauth: OAuthService;
let alice: string;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  t = Date.parse("2026-12-01T12:00:00Z");
  oauth = new OAuthService(db, ISSUER, () => new Date(t));
  alice = (await db.insert(users).values({ email: "alice@example.com" }).returning())[0]!.id;
});
afterEach(async () => close());

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

async function connect(redirect = "http://127.0.0.1:33418/callback") {
  const client = await oauth.register({ client_name: "Claude Code", redirect_uris: [redirect] });
  const { verifier, challenge } = pkce();
  const v = await oauth.validateAuthorize({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    resource: `${ISSUER}/mcp`,
  });
  const back = new URL(await oauth.approve(alice, v));
  return { client, verifier, code: back.searchParams.get("code")!, back, redirect };
}

describe("metadata", () => {
  it("advertises PKCE S256, DCR and the protected resource", () => {
    const as = oauth.authorizationServerMetadata();
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect(as.registration_endpoint).toBe(`${ISSUER}/oauth/register`);
    expect(oauth.protectedResourceMetadata()).toMatchObject({
      resource: `${ISSUER}/mcp`,
      authorization_servers: [ISSUER],
    });
  });
});

describe("registration", () => {
  it("accepts https, loopback http and private-use schemes; rejects the rest", async () => {
    for (const ok of [
      "https://claude.ai/api/mcp/auth_callback",
      "http://localhost:6274/cb",
      "http://127.0.0.1/cb",
      "cursor://anysphere.cursor-retrieval/oauth/callback",
    ])
      expect(isAllowedRedirectUri(ok), ok).toBe(true);
    for (const bad of [
      "http://evil.com/cb",
      "javascript:alert(1)",
      "data:text/html,x",
      "https://x.com/cb#frag",
      "not a url",
    ])
      expect(isAllowedRedirectUri(bad), bad).toBe(false);
    await expect(oauth.register({ redirect_uris: ["http://evil.com/cb"] })).rejects.toMatchObject({
      code: "invalid_redirect_uri",
    });
    await expect(
      oauth.register({
        redirect_uris: ["https://a/cb"],
        token_endpoint_auth_method: "client_secret_basic",
      }),
    ).rejects.toMatchObject({ code: "invalid_client_metadata" });
  });

  it("loopback redirects may change port, nothing else", () => {
    expect(redirectMatches("http://127.0.0.1:1000/cb", "http://127.0.0.1:2000/cb")).toBe(true);
    expect(redirectMatches("http://127.0.0.1:1000/cb", "http://127.0.0.1:2000/other")).toBe(false);
    expect(redirectMatches("https://a.com/cb", "https://a.com/cb?x=1")).toBe(false);
  });
});

describe("authorization code + PKCE", () => {
  it("full flow: code -> tokens -> verified access", async () => {
    const { client, verifier, code, back, redirect } = await connect();
    expect(back.searchParams.get("state")).toBe("xyz");
    expect(back.searchParams.get("iss")).toBe(ISSUER);
    const tok = await oauth.token({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: client.client_id,
      redirect_uri: redirect,
      resource: `${ISSUER}/mcp`,
    });
    expect(tok.token_type).toBe("Bearer");
    expect(tok.scope).toBe("workspaces:read workspaces:act");
    const info = await oauth.verifyAccess(tok.access_token);
    expect(info).toMatchObject({
      userId: alice,
      clientName: "Claude Code",
      scopes: ["workspaces:read", "workspaces:act"],
    });
    expect(JSON.stringify(await db.select().from(oauthTokens))).not.toContain(tok.access_token);
  });

  it("requires S256 PKCE and an exact redirect", async () => {
    const client = await oauth.register({ redirect_uris: ["https://app.example/cb"] });
    const base = {
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: "https://app.example/cb",
      code_challenge: pkce().challenge,
    };
    await expect(
      oauth.validateAuthorize({ ...base, code_challenge_method: "plain" }),
    ).rejects.toMatchObject({ code: "invalid_request", redirectable: true });
    await expect(
      oauth.validateAuthorize({
        ...base,
        code_challenge_method: "S256",
        redirect_uri: "https://app.example/other",
      }),
    ).rejects.toMatchObject({ code: "invalid_request", redirectable: false });
    await expect(
      oauth.validateAuthorize({ ...base, code_challenge_method: "S256", scope: "root" }),
    ).rejects.toMatchObject({ code: "invalid_scope" });
    await expect(
      oauth.validateAuthorize({
        ...base,
        code_challenge_method: "S256",
        resource: "https://other/mcp",
      }),
    ).rejects.toMatchObject({ code: "invalid_target" });
  });

  it("wrong verifier, other client, expired code all fail", async () => {
    const { client, code, verifier } = await connect();
    await expect(
      oauth.token({
        grant_type: "authorization_code",
        code,
        code_verifier: pkce().verifier,
        client_id: client.client_id,
      }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
    const other = await oauth.register({ redirect_uris: ["https://x.example/cb"] });
    await expect(
      oauth.token({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: other.client_id,
      }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
    t += 61_000;
    await expect(
      oauth.token({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: client.client_id,
      }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("a replayed code revokes the tokens it produced", async () => {
    const { client, code, verifier } = await connect();
    const tok = await oauth.token({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: client.client_id,
    });
    await expect(
      oauth.token({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: client.client_id,
      }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
    expect(await oauth.verifyAccess(tok.access_token)).toBeNull();
  });

  it("denial redirects with access_denied", async () => {
    const client = await oauth.register({ redirect_uris: ["https://app.example/cb"] });
    const v = await oauth.validateAuthorize({
      response_type: "code",
      client_id: client.client_id,
      code_challenge: pkce().challenge,
      code_challenge_method: "S256",
      state: "s",
    });
    const u = new URL(oauth.deny(v));
    expect(u.searchParams.get("error")).toBe("access_denied");
    expect(await db.select().from(oauthCodes)).toHaveLength(0);
  });
});

describe("tokens", () => {
  it("access tokens expire after an hour", async () => {
    const { client, code, verifier } = await connect();
    const tok = await oauth.token({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: client.client_id,
    });
    t += 3600_000 + 1;
    expect(await oauth.verifyAccess(tok.access_token)).toBeNull();
  });

  it("refresh rotates; reusing an old refresh token revokes everything", async () => {
    const { client, code, verifier } = await connect();
    const first = await oauth.token({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: client.client_id,
    });
    const second = await oauth.token({
      grant_type: "refresh_token",
      refresh_token: first.refresh_token,
      client_id: client.client_id,
    });
    expect(await oauth.verifyAccess(first.access_token)).toBeNull(); // old access dies with rotation
    expect(await oauth.verifyAccess(second.access_token)).not.toBeNull();
    await expect(
      oauth.token({
        grant_type: "refresh_token",
        refresh_token: first.refresh_token,
        client_id: client.client_id,
      }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
    expect(await oauth.verifyAccess(second.access_token)).toBeNull();
    expect((await db.select().from(auditLogs)).map((a) => a.meta?.reason)).toContain(
      "refresh_reuse",
    );
  });

  it("refresh can't widen scopes", async () => {
    const client = await oauth.register({ redirect_uris: ["https://app.example/cb"] });
    const { verifier, challenge } = pkce();
    const v = await oauth.validateAuthorize({
      response_type: "code",
      client_id: client.client_id,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "workspaces:read",
    });
    const code = new URL(await oauth.approve(alice, v)).searchParams.get("code")!;
    const tok = await oauth.token({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: client.client_id,
    });
    expect(tok.scope).toBe("workspaces:read");
    await expect(
      oauth.token({
        grant_type: "refresh_token",
        refresh_token: tok.refresh_token,
        client_id: client.client_id,
        scope: "workspaces:act",
      }),
    ).rejects.toMatchObject({ code: "invalid_scope" });
  });

  it("revoke one connection, or kill all agent access", async () => {
    const a = await connect();
    const ta = await oauth.token({
      grant_type: "authorization_code",
      code: a.code,
      code_verifier: a.verifier,
      client_id: a.client.client_id,
    });
    const b = await connect("https://claude.ai/api/mcp/auth_callback");
    const tb = await oauth.token({
      grant_type: "authorization_code",
      code: b.code,
      code_verifier: b.verifier,
      client_id: b.client.client_id,
    });
    const grants = await oauth.listGrants(alice);
    expect(grants).toHaveLength(2);
    expect(
      await oauth.revokeGrant(alice, grants.find((g) => g.redirectHost === "claude.ai")!.id),
    ).toBe(true);
    expect(await oauth.verifyAccess(tb.access_token)).toBeNull();
    expect(await oauth.verifyAccess(ta.access_token)).not.toBeNull();
    expect(await oauth.revokeAll(alice)).toBe(1);
    expect(await oauth.verifyAccess(ta.access_token)).toBeNull();
    expect(await oauth.listGrants(alice)).toHaveLength(0);
  });

  it("RFC 7009 revocation by the client", async () => {
    const a = await connect();
    const tok = await oauth.token({
      grant_type: "authorization_code",
      code: a.code,
      code_verifier: a.verifier,
      client_id: a.client.client_id,
    });
    await oauth.revokeToken(tok.refresh_token);
    expect(await oauth.verifyAccess(tok.access_token)).toBeNull();
    await expect(oauth.revokeToken("pdr_unknown")).resolves.toBeUndefined();
  });

  it("other users can't revoke your connections", async () => {
    const a = await connect();
    await oauth.token({
      grant_type: "authorization_code",
      code: a.code,
      code_verifier: a.verifier,
      client_id: a.client.client_id,
    });
    const bob = (await db.insert(users).values({ email: "bob@example.com" }).returning())[0]!.id;
    const [g] = await oauth.listGrants(alice);
    expect(await oauth.revokeGrant(bob, g!.id)).toBe(false);
    expect(await oauth.listGrants(alice)).toHaveLength(1);
  });
});
