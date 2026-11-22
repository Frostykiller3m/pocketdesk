import { DrizzleAdapter } from "@auth/drizzle-adapter";
import type { NextAuthConfig } from "next-auth";
import type { EmailConfig } from "next-auth/providers/email";
import GitHub from "next-auth/providers/github";
import type { Db } from "../db/client";
import { accounts, sessions, users, verificationTokens } from "../db/schema";
import { isAllowedEmail } from "./allowlist";
import { recordAudit, revokeAllSessions } from "./audit";
import { emailSignInEnabled, sendVerificationRequest } from "./email";

const SESSION_MAX_AGE_S = 8 * 60 * 60; // matches the 8 h workspace cap
const MAGIC_LINK_MAX_AGE_S = 10 * 60;

function emailProvider(): EmailConfig {
  return {
    id: "email",
    type: "email",
    name: "Email",
    from: "Pocketdesk <no-reply@pocketdesk.local>",
    maxAge: MAGIC_LINK_MAX_AGE_S,
    options: {},
    sendVerificationRequest: ({ identifier, url }) => sendVerificationRequest({ identifier, url }),
  } as EmailConfig;
}

export function buildAuthConfig(db: Db, env: NodeJS.ProcessEnv = process.env): NextAuthConfig {
  const providers: NextAuthConfig["providers"] = [];
  if (env.GITHUB_ID && env.GITHUB_SECRET) {
    providers.push(GitHub({ clientId: env.GITHUB_ID, clientSecret: env.GITHUB_SECRET }));
  }
  if (emailSignInEnabled(env)) providers.push(emailProvider());

  return {
    adapter: DrizzleAdapter(db, {
      usersTable: users,
      accountsTable: accounts,
      sessionsTable: sessions,
      verificationTokensTable: verificationTokens,
    }),
    providers,
    // Database sessions so logout can be enforced server-side (JWTs can't be revoked).
    session: { strategy: "database", maxAge: SESSION_MAX_AGE_S, updateAge: 15 * 60 },
    pages: { signIn: "/login", verifyRequest: "/login?sent=1" },
    trustHost: true,
    callbacks: {
      // Invite-only demos: refuse sign-in (and magic links) for addresses not on ALLOWED_EMAILS.
      signIn({ user }) {
        return isAllowedEmail(user.email, env.ALLOWED_EMAILS);
      },
      session({ session, user }) {
        if (session.user && user) session.user.id = user.id;
        return session;
      },
    },
    events: {
      async createUser({ user }) {
        if (user.id) await recordAudit(db, { userId: user.id, action: "auth.user_created" });
      },
      async signIn({ user, account }) {
        if (user.id) {
          await recordAudit(db, {
            userId: user.id,
            action: "auth.sign_in",
            meta: { provider: account?.provider ?? "unknown" },
          });
        }
      },
      async signOut(message) {
        const userId = "session" in message && message.session ? message.session.userId : undefined;
        if (!userId) return;
        await recordAudit(db, { userId, action: "auth.sign_out" });
        await revokeAllSessions(db, userId);
      },
    },
  };
}
