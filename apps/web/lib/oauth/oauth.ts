import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../auth/audit";
import type { Db } from "../db/client";
import { oauthClients, oauthCodes, oauthGrants, oauthTokens } from "../db/schema";

/**
 * A small OAuth 2.1 authorization server for the MCP endpoint: dynamic client registration
 * (RFC 7591), authorization code + PKCE S256 only, public clients, rotating refresh tokens with
 * reuse detection, resource indicators (RFC 8707), revocation (RFC 7009). Tokens are opaque and
 * stored hashed.
 */

export const SCOPES = {
  "workspaces:read": "See your workspaces, read files and logs",
  "workspaces:act":
    "Start and stop workspaces, write files and run commands (risky ones ask you first)",
} as const;
export type Scope = keyof typeof SCOPES;
export const ALL_SCOPES = Object.keys(SCOPES) as Scope[];

export const ACCESS_TTL_S = 60 * 60;
export const REFRESH_TTL_S = 30 * 24 * 60 * 60;
const CODE_TTL_MS = 60_000;

export type OAuthErrorCode =
  | "invalid_request"
  | "invalid_client"
  | "invalid_grant"
  | "unauthorized_client"
  | "unsupported_grant_type"
  | "unsupported_response_type"
  | "invalid_scope"
  | "access_denied"
  | "invalid_redirect_uri"
  | "invalid_client_metadata"
  | "invalid_target";

export class OAuthError extends Error {
  constructor(
    readonly code: OAuthErrorCode,
    message: string,
    /** True once client_id and redirect_uri are verified: errors go back to the client. */
    readonly redirectable = false,
  ) {
    super(message);
  }
  toJSON() {
    return { error: this.code, error_description: this.message };
  }
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const token = () => randomBytes(32).toString("base64url");

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const FORBIDDEN_SCHEMES = new Set([
  "javascript:",
  "data:",
  "file:",
  "vbscript:",
  "blob:",
  "about:",
]);

/** https, http on loopback (RFC 8252 §7.3), or a private-use scheme like cursor:// (§7.1). */
export function isAllowedRedirectUri(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === "https:") return true;
  if (u.protocol === "http:") return LOOPBACK.has(u.hostname);
  return !FORBIDDEN_SCHEMES.has(u.protocol) && /^[a-z][a-z0-9+.-]*:$/.test(u.protocol);
}

/** Exact match, except loopback ports may differ (native apps pick a free port). */
export function redirectMatches(registered: string, given: string): boolean {
  if (registered === given) return true;
  try {
    const a = new URL(registered);
    const b = new URL(given);
    return (
      a.protocol === "http:" &&
      b.protocol === "http:" &&
      LOOPBACK.has(a.hostname) &&
      a.hostname === b.hostname &&
      a.pathname === b.pathname &&
      a.search === b.search
    );
  } catch {
    return false;
  }
}

const RegisterInput = z.object({
  client_name: z.string().trim().min(1).max(100).optional(),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  token_endpoint_auth_method: z.string().optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
});

export interface AuthorizeParams {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  scope?: string;
  state?: string;
  resource?: string;
}

export interface ValidAuthorize {
  client: { id: string; name: string };
  redirectUri: string;
  codeChallenge: string;
  scopes: Scope[];
  state?: string;
}

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface AccessInfo {
  userId: string;
  clientId: string;
  clientName: string;
  grantId: string;
  scopes: Scope[];
  expiresAt: number;
}

export class OAuthService {
  constructor(
    private readonly db: Db,
    /** Public origin of the app, e.g. https://pocketdesk.example.com (the issuer). */
    readonly issuer: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.issuer = issuer.replace(/\/+$/, "");
  }

  get resource(): string {
    return `${this.issuer}/mcp`;
  }

  private checkResource(resource: string | undefined | null) {
    if (resource && resource.replace(/\/+$/, "") !== this.resource)
      throw new OAuthError("invalid_target", "Unknown resource");
  }

  // ---------- metadata ----------

  authorizationServerMetadata() {
    return {
      issuer: this.issuer,
      authorization_endpoint: `${this.issuer}/oauth/authorize`,
      token_endpoint: `${this.issuer}/oauth/token`,
      registration_endpoint: `${this.issuer}/oauth/register`,
      revocation_endpoint: `${this.issuer}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ALL_SCOPES,
      service_documentation: `${this.issuer}/docs/mcp`,
    };
  }

  protectedResourceMetadata() {
    return {
      resource: this.resource,
      authorization_servers: [this.issuer],
      scopes_supported: ALL_SCOPES,
      bearer_methods_supported: ["header"],
      resource_name: "Pocketdesk",
    };
  }

  // ---------- registration ----------

  async register(input: unknown) {
    const p = RegisterInput.safeParse(input);
    if (!p.success) throw new OAuthError("invalid_client_metadata", "Invalid client metadata");
    const bad = p.data.redirect_uris.find((u) => !isAllowedRedirectUri(u));
    if (bad) throw new OAuthError("invalid_redirect_uri", `Redirect URI not allowed: ${bad}`);
    if (p.data.token_endpoint_auth_method && p.data.token_endpoint_auth_method !== "none")
      throw new OAuthError("invalid_client_metadata", "Only public clients (auth method none)");
    const [c] = await this.db
      .insert(oauthClients)
      .values({ name: p.data.client_name ?? "Unnamed AI app", redirectUris: p.data.redirect_uris })
      .returning();
    return {
      client_id: c!.id,
      client_name: c!.name,
      redirect_uris: c!.redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_id_issued_at: Math.floor(c!.createdAt.getTime() / 1000),
    };
  }

  // ---------- authorize ----------

  async validateAuthorize(p: AuthorizeParams): Promise<ValidAuthorize> {
    if (!p.client_id) throw new OAuthError("invalid_request", "Missing client_id");
    const [client] = await this.db
      .select()
      .from(oauthClients)
      .where(eq(oauthClients.id, p.client_id));
    if (!client) throw new OAuthError("invalid_client", "Unknown client");
    const redirectUri =
      p.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
    if (!redirectUri || !client.redirectUris.some((r) => redirectMatches(r, redirectUri)))
      throw new OAuthError("invalid_request", "redirect_uri doesn't match the registered ones");
    // From here on, errors can be sent back to the client's redirect URI.
    if (p.response_type !== "code")
      throw new OAuthError("unsupported_response_type", "Only response_type=code", true);
    if (
      p.code_challenge_method !== "S256" ||
      !p.code_challenge ||
      !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge)
    )
      throw new OAuthError("invalid_request", "PKCE with S256 is required", true);
    try {
      this.checkResource(p.resource);
    } catch (e) {
      throw new OAuthError("invalid_target", (e as Error).message, true);
    }
    const requested = (p.scope ?? ALL_SCOPES.join(" ")).split(/\s+/).filter(Boolean);
    const unknown = requested.filter((s) => !(s in SCOPES));
    if (unknown.length)
      throw new OAuthError("invalid_scope", `Unknown scope: ${unknown.join(", ")}`, true);
    const scopes = (requested.length ? requested : ALL_SCOPES) as Scope[];
    return {
      client: { id: client.id, name: client.name },
      redirectUri,
      codeChallenge: p.code_challenge,
      scopes: [...new Set(scopes)],
      state: p.state,
    };
  }

  private redirect(v: ValidAuthorize, params: Record<string, string>): string {
    const u = new URL(v.redirectUri);
    for (const [k, val] of Object.entries(params)) u.searchParams.set(k, val);
    if (v.state !== undefined) u.searchParams.set("state", v.state);
    u.searchParams.set("iss", this.issuer); // RFC 9207
    return u.toString();
  }

  errorRedirect(
    v: ValidAuthorize | { redirectUri: string; state?: string },
    err: OAuthError,
  ): string {
    return this.redirect(v as ValidAuthorize, { error: err.code, error_description: err.message });
  }

  /** The signed-in user approved: create/refresh the grant, return the redirect with a code. */
  async approve(userId: string, v: ValidAuthorize): Promise<string> {
    const [existing] = await this.db
      .select()
      .from(oauthGrants)
      .where(
        and(
          eq(oauthGrants.userId, userId),
          eq(oauthGrants.clientId, v.client.id),
          isNull(oauthGrants.revokedAt),
        ),
      );
    let grantId: string;
    if (existing) {
      grantId = existing.id;
      await this.db
        .update(oauthGrants)
        .set({ scopes: v.scopes })
        .where(eq(oauthGrants.id, grantId));
    } else {
      const [g] = await this.db
        .insert(oauthGrants)
        .values({ userId, clientId: v.client.id, scopes: v.scopes, createdAt: this.now() })
        .returning();
      grantId = g!.id;
    }
    const code = token();
    await this.db.insert(oauthCodes).values({
      codeHash: sha(code),
      grantId,
      redirectUri: v.redirectUri,
      codeChallenge: v.codeChallenge,
      expiresAt: new Date(this.now().getTime() + CODE_TTL_MS),
    });
    await recordAudit(this.db, {
      userId,
      action: "mcp.authorized",
      target: v.client.id,
      meta: { client: v.client.name, scopes: v.scopes },
    });
    return this.redirect(v, { code });
  }

  deny(v: ValidAuthorize): string {
    return this.errorRedirect(v, new OAuthError("access_denied", "The user said no"));
  }

  // ---------- token ----------

  async token(form: Record<string, string | undefined>): Promise<TokenResponse> {
    this.checkResource(form.resource);
    if (form.grant_type === "authorization_code") return this.exchangeCode(form);
    if (form.grant_type === "refresh_token") return this.refresh(form);
    throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token");
  }

  private async exchangeCode(f: Record<string, string | undefined>): Promise<TokenResponse> {
    if (!f.code || !f.code_verifier || !f.client_id)
      throw new OAuthError("invalid_request", "code, code_verifier and client_id are required");
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(f.code_verifier))
      throw new OAuthError("invalid_grant", "Bad code_verifier");
    const [row] = await this.db
      .select({ code: oauthCodes, grant: oauthGrants })
      .from(oauthCodes)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthCodes.grantId))
      .where(eq(oauthCodes.codeHash, sha(f.code)));
    if (!row) throw new OAuthError("invalid_grant", "Unknown code");
    const { code, grant } = row;
    if (code.usedAt) {
      // A replayed code: assume it leaked and kill what it produced (RFC 9700 §4.2.4).
      await this.revokeGrantInternal(grant.id, "code_replay");
      throw new OAuthError("invalid_grant", "Code already used");
    }
    if (grant.clientId !== f.client_id)
      throw new OAuthError("invalid_grant", "Code was issued to another client");
    if (code.expiresAt <= this.now()) throw new OAuthError("invalid_grant", "Code expired");
    if (f.redirect_uri && f.redirect_uri !== code.redirectUri)
      throw new OAuthError("invalid_grant", "redirect_uri mismatch");
    const challenge = createHash("sha256").update(f.code_verifier).digest("base64url");
    if (!safeEq(challenge, code.codeChallenge))
      throw new OAuthError("invalid_grant", "PKCE check failed");
    if (grant.revokedAt) throw new OAuthError("invalid_grant", "Access was revoked");
    const used = await this.db
      .update(oauthCodes)
      .set({ usedAt: this.now() })
      .where(and(eq(oauthCodes.codeHash, code.codeHash), isNull(oauthCodes.usedAt)))
      .returning();
    if (used.length === 0) throw new OAuthError("invalid_grant", "Code already used");
    return this.issue(grant.id, grant.scopes as Scope[]);
  }

  private async refresh(f: Record<string, string | undefined>): Promise<TokenResponse> {
    if (!f.refresh_token || !f.client_id)
      throw new OAuthError("invalid_request", "refresh_token and client_id are required");
    const [row] = await this.db
      .select({ tok: oauthTokens, grant: oauthGrants })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
      .where(eq(oauthTokens.refreshHash, sha(f.refresh_token)));
    if (!row || row.grant.clientId !== f.client_id)
      throw new OAuthError("invalid_grant", "Unknown refresh token");
    if (row.grant.revokedAt) throw new OAuthError("invalid_grant", "Access was revoked");
    if (row.tok.rotatedAt) {
      // Refresh token reuse: someone else has a copy. Revoke the whole connection.
      await this.revokeGrantInternal(row.grant.id, "refresh_reuse");
      throw new OAuthError("invalid_grant", "Refresh token already used; access revoked");
    }
    if (row.tok.refreshExpiresAt <= this.now())
      throw new OAuthError("invalid_grant", "Refresh token expired");
    const rotated = await this.db
      .update(oauthTokens)
      .set({ rotatedAt: this.now(), accessExpiresAt: this.now() })
      .where(and(eq(oauthTokens.id, row.tok.id), isNull(oauthTokens.rotatedAt)))
      .returning();
    if (rotated.length === 0) {
      await this.revokeGrantInternal(row.grant.id, "refresh_reuse");
      throw new OAuthError("invalid_grant", "Refresh token already used; access revoked");
    }
    let scopes = row.grant.scopes as Scope[];
    if (f.scope) {
      const asked = f.scope.split(/\s+/).filter(Boolean) as Scope[];
      if (asked.some((s) => !scopes.includes(s)))
        throw new OAuthError("invalid_scope", "Can't widen scopes on refresh");
      scopes = asked;
    }
    return this.issue(row.grant.id, scopes);
  }

  private async issue(grantId: string, scopes: Scope[]): Promise<TokenResponse> {
    const access = `pda_${token()}`;
    const refresh = `pdr_${token()}`;
    const now = this.now().getTime();
    await this.db.insert(oauthTokens).values({
      grantId,
      accessHash: sha(access),
      refreshHash: sha(refresh),
      accessExpiresAt: new Date(now + ACCESS_TTL_S * 1000),
      refreshExpiresAt: new Date(now + REFRESH_TTL_S * 1000),
    });
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_S,
      refresh_token: refresh,
      scope: scopes.join(" "),
    };
  }

  // ---------- resource server side ----------

  async verifyAccess(bearer: string | undefined): Promise<AccessInfo | null> {
    if (!bearer?.startsWith("pda_") || bearer.length > 100) return null;
    const [row] = await this.db
      .select({ tok: oauthTokens, grant: oauthGrants, client: oauthClients })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
      .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
      .where(
        and(
          eq(oauthTokens.accessHash, sha(bearer)),
          gt(oauthTokens.accessExpiresAt, this.now()),
          isNull(oauthGrants.revokedAt),
        ),
      );
    if (!row) return null;
    const last = row.grant.lastUsedAt?.getTime() ?? 0;
    if (this.now().getTime() - last > 60_000)
      await this.db
        .update(oauthGrants)
        .set({ lastUsedAt: this.now() })
        .where(eq(oauthGrants.id, row.grant.id));
    return {
      userId: row.grant.userId,
      clientId: row.client.id,
      clientName: row.client.name,
      grantId: row.grant.id,
      scopes: row.grant.scopes as Scope[],
      expiresAt: Math.floor(row.tok.accessExpiresAt.getTime() / 1000),
    };
  }

  // ---------- revocation / "Connected AI apps" ----------

  /** RFC 7009: revoke an access or refresh token. Unknown tokens are not an error. */
  async revokeToken(tok: string | undefined): Promise<void> {
    if (!tok) return;
    const h = sha(tok);
    const [row] = await this.db
      .select()
      .from(oauthTokens)
      .where(
        tok.startsWith("pdr_") ? eq(oauthTokens.refreshHash, h) : eq(oauthTokens.accessHash, h),
      );
    if (row) await this.revokeGrantInternal(row.grantId, "client_revoked");
  }

  async listGrants(userId: string) {
    const rows = await this.db
      .select({ grant: oauthGrants, client: oauthClients })
      .from(oauthGrants)
      .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
      .where(and(eq(oauthGrants.userId, userId), isNull(oauthGrants.revokedAt)))
      .orderBy(desc(oauthGrants.createdAt));
    return rows.map(({ grant, client }) => ({
      id: grant.id,
      clientName: client.name,
      redirectHost: safeHost(client.redirectUris[0]),
      scopes: grant.scopes,
      createdAt: grant.createdAt.toISOString(),
      lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
    }));
  }

  async revokeGrant(userId: string, grantId: string): Promise<boolean> {
    const [g] = await this.db
      .select()
      .from(oauthGrants)
      .where(
        and(
          eq(oauthGrants.id, grantId),
          eq(oauthGrants.userId, userId),
          isNull(oauthGrants.revokedAt),
        ),
      );
    if (!g) return false;
    await this.revokeGrantInternal(g.id, "user_revoked");
    return true;
  }

  /** "Kill all agent access". */
  async revokeAll(userId: string): Promise<number> {
    const live = await this.db
      .select({ id: oauthGrants.id })
      .from(oauthGrants)
      .where(and(eq(oauthGrants.userId, userId), isNull(oauthGrants.revokedAt)));
    for (const g of live) await this.revokeGrantInternal(g.id, "kill_all");
    return live.length;
  }

  private async revokeGrantInternal(grantId: string, reason: string) {
    const [g] = await this.db
      .update(oauthGrants)
      .set({ revokedAt: this.now() })
      .where(eq(oauthGrants.id, grantId))
      .returning();
    await this.db.delete(oauthTokens).where(eq(oauthTokens.grantId, grantId));
    await this.db.delete(oauthCodes).where(eq(oauthCodes.grantId, grantId));
    if (g)
      await recordAudit(this.db, {
        userId: g.userId,
        action: "mcp.revoked",
        target: g.clientId,
        meta: { reason },
      });
  }
}

function safeEq(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
function safeHost(u: string | undefined) {
  try {
    return u ? new URL(u).host || new URL(u).protocol : "";
  } catch {
    return "";
  }
}
