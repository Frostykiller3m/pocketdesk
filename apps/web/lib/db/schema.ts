import { sql } from "drizzle-orm";
import {
  boolean,
  uniqueIndex,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

// ---------- Auth.js tables (shape required by @auth/drizzle-adapter) ----------

export const users = pgTable("user", {
  id: id(),
  name: text("name"),
  email: text("email").unique(),
  emailVerified: timestamp("emailVerified", { mode: "date" }),
  image: text("image"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  /** Session recaps on/off (on by default). */
  recapEnabled: boolean("recap_enabled").notNull().default(true),
  /** The user's home key (LUKS passphrase), AES-256-GCM-wrapped with VAULT_MASTER_KEY. */
  homeKeyWrapped: text("home_key_wrapped"),
  /** Which Web Push notifications the user wants. */
  pushPrefs: jsonb("push_prefs")
    .$type<{ build: boolean; autostop: boolean; recap: boolean; approval?: boolean }>()
    .notNull()
    .default({ build: true, autostop: true, recap: true }),
});

export const accounts = pgTable(
  "account",
  {
    userId: text("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("providerAccountId").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerAccountId] })],
);

export const sessions = pgTable(
  "session",
  {
    sessionToken: text("sessionToken").primaryKey(),
    userId: text("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expires: timestamp("expires", { mode: "date" }).notNull(),
    /** Lab-mode session (QR login on a shared computer): session-only cookie, never extended. */
    lab: boolean("lab").notNull().default(false),
  },
  (t) => [index("session_user_idx").on(t.userId)],
);

export const verificationTokens = pgTable(
  "verificationToken",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { mode: "date" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

// ---------- Pocketdesk tables ----------

export const workspaceStatus = pgEnum("workspace_status", [
  "creating",
  "stopped",
  "starting",
  "running",
  "stopping",
  "burning",
  "error",
]);

export interface WorkspaceLimits {
  cpus: number;
  memoryMb: number;
  diskGb: number;
}

export const workspaces = pgTable(
  "workspace",
  {
    /** URL-safe id used in /ws/<id>/ paths; validated with WorkspaceId from @pocketdesk/core. */
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    template: text("template").notNull(),
    status: workspaceStatus("status").notNull().default("stopped"),
    imageTag: text("image_tag"),
    limits: jsonb("limits")
      .$type<WorkspaceLimits>()
      .notNull()
      .default(sql`'{"cpus":2,"memoryMb":4096,"diskGb":10}'::jsonb`),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
    /** Set when the container starts; drives the 8 h hard stop. */
    startedAt: timestamp("started_at", { mode: "date" }),
    /** Last proxied request (throttled); drives the idle stop. */
    lastUsedAt: timestamp("last_used_at", { mode: "date" }),
    /** Short, user-safe reason when status is "error". */
    lastError: text("last_error"),
    /** Set when created from a GitHub repo. */
    repoUrl: text("repo_url"),
    repoSha: text("repo_sha"),
    /** The environment config the user approved (EnvironmentConfig). */
    config: jsonb("config").$type<Record<string, unknown>>(),
    configApprovedAt: timestamp("config_approved_at", { mode: "date" }),
    /** Repo setup: null (not yet), running, done, failed. */
    setupStatus: text("setup_status").$type<"running" | "done" | "failed">(),
    /** Last 200 lines of the image build / setup log, secrets masked. */
    setupLog: text("setup_log"),
    /** Claude's short tour of the repo at repoSha, wrapped (private repos are private). */
    tourWrapped: text("tour_wrapped"),
    /** When the "auto-stop in 5 min" push went out (sent again only after new activity). */
    stopWarnedAt: timestamp("stop_warned_at", { mode: "date" }),
    /** Started from a Lab-mode session (downloads/uploads off); only Lab sessions open it. */
    labMode: boolean("lab_mode").notNull().default(false),
  },
  (t) => [index("workspace_owner_idx").on(t.ownerId), index("workspace_status_idx").on(t.status)],
);

export const auditLogs = pgTable(
  "audit_log",
  {
    id: id(),
    /** Null for events with no signed-in user (e.g. a failed sign-in). */
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    target: text("target"),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  },
  (t) => [index("audit_user_idx").on(t.userId), index("audit_created_idx").on(t.createdAt)],
);

export const wipeCertificates = pgTable(
  "wipe_certificate",
  {
    id: id(),
    /** Kept when the user is later deleted, so the certificate stays verifiable. */
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    kind: text("kind").$type<"workspace" | "everything">().notNull(),
    body: jsonb("body").$type<Record<string, unknown>>().notNull(),
    sha256: text("sha256").notNull(),
    signature: text("signature").notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  },
  (t) => [index("wipe_user_idx").on(t.userId)],
);

/** Per-user secrets (API tokens etc.), AES-256-GCM-wrapped with VAULT_MASTER_KEY. */
export const vaultSecrets = pgTable(
  "vault_secret",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Env-var style name, e.g. GH_TOKEN. Shown in the UI; the value never is. */
    name: text("name").notNull(),
    valueWrapped: text("value_wrapped").notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("vault_user_name_idx").on(t.userId, t.name)],
);

/** Latest session recap per workspace, wrapped (it describes what the user was doing). */
export const recaps = pgTable(
  "recap",
  {
    workspaceId: text("workspace_id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceName: text("workspace_name").notNull(),
    bodyWrapped: text("body_wrapped").notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  },
  (t) => [index("recap_user_idx").on(t.userId)],
);

/** Web Push subscriptions, personal devices only (never Lab mode). */
export const pushSubscriptions = pgTable(
  "push_subscription",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  },
  (t) => [index("push_user_idx").on(t.userId)],
);

/**
 * QR sign-in requests. The QR carries a random request id (only its hash is stored); the lab
 * computer also holds a separate poll secret in a cookie, so seeing the QR is not enough to
 * receive the session.
 */
export const qrLogins = pgTable(
  "qr_login",
  {
    idHash: text("id_hash").primaryKey(),
    code: text("code").notNull().unique(),
    pollSecretHash: text("poll_secret_hash").notNull(),
    device: jsonb("device").$type<{ browser: string; os: string; ip: string | null }>().notNull(),
    status: text("status", { enum: ["pending", "approved", "denied", "consumed"] })
      .notNull()
      .default("pending"),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { mode: "date" }).notNull(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    decidedAt: timestamp("decided_at", { mode: "date" }),
  },
  (t) => [index("qr_expires_idx").on(t.expiresAt)],
);

// ---------- OAuth 2.1 for the MCP server ("bring your own AI") ----------

/** Dynamically registered MCP clients (RFC 7591). Public clients: no secret, PKCE required. */
export const oauthClients = pgTable("oauth_client", {
  id: id(),
  name: text("name").notNull(),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

/** One per (user, approval): what "Connected AI apps" lists and revokes. */
export const oauthGrants = pgTable(
  "oauth_grant",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    scopes: jsonb("scopes").$type<string[]>().notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { mode: "date" }),
    revokedAt: timestamp("revoked_at", { mode: "date" }),
  },
  (t) => [index("oauth_grant_user_idx").on(t.userId)],
);

/** Authorization codes: hashed, single use, 60 s. */
export const oauthCodes = pgTable("oauth_code", {
  codeHash: text("code_hash").primaryKey(),
  grantId: text("grant_id")
    .notNull()
    .references(() => oauthGrants.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
  usedAt: timestamp("used_at", { mode: "date" }),
});

/** Access + refresh tokens (hashed). Refresh tokens rotate; reuse revokes the grant. */
export const oauthTokens = pgTable(
  "oauth_token",
  {
    id: id(),
    grantId: text("grant_id")
      .notNull()
      .references(() => oauthGrants.id, { onDelete: "cascade" }),
    accessHash: text("access_hash").notNull().unique(),
    refreshHash: text("refresh_hash").notNull().unique(),
    accessExpiresAt: timestamp("access_expires_at", { mode: "date" }).notNull(),
    refreshExpiresAt: timestamp("refresh_expires_at", { mode: "date" }).notNull(),
    /** Set when the refresh token was exchanged (rotation). */
    rotatedAt: timestamp("rotated_at", { mode: "date" }),
  },
  (t) => [index("oauth_token_grant_idx").on(t.grantId)],
);

/**
 * A human-in-the-loop approval for a risky agent action, used when the MCP client can't ask the
 * user itself (no elicitation): the PWA shows it and pushes a notification. Single use.
 */
export const mcpApprovals = pgTable(
  "mcp_approval",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    grantId: text("grant_id").notNull(),
    clientName: text("client_name").notNull(),
    workspaceId: text("workspace_id").notNull(),
    kind: text("kind", { enum: ["run_command", "restore_snapshot"] }).notNull(),
    /** What the user sees: the exact command / snapshot name. */
    detail: text("detail").notNull(),
    reasons: jsonb("reasons").$type<string[]>().notNull(),
    /** sha256 of kind + workspace + detail (+cwd): an approval only unlocks that exact action. */
    actionHash: text("action_hash").notNull(),
    status: text("status", { enum: ["pending", "approved", "denied", "used"] })
      .notNull()
      .default("pending"),
    createdAt: timestamp("created_at", { mode: "date" }).notNull(),
    expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
    decidedAt: timestamp("decided_at", { mode: "date" }),
  },
  (t) => [index("mcp_approval_user_idx").on(t.userId)],
);
