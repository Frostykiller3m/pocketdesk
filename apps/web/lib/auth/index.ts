import NextAuth from "next-auth";
import type { Session } from "next-auth";
import { cookies } from "next/headers";
import { getDb } from "../db/client";
import { buildAuthConfig } from "./config";
import { LAB_COOKIES, labSession, type LabSession } from "./lab-session";

const nextAuth = NextAuth(() => buildAuthConfig(getDb()));
export const { handlers, signIn, signOut } = nextAuth;

export type AppSession = (Session & { lab?: false }) | LabSession;

/** The signed-in user: a normal Auth.js session, else a Lab-mode (QR) session. */
export async function auth(): Promise<AppSession | null> {
  const s = (await nextAuth.auth()) as Session | null;
  if (s?.user?.id) return s;
  const jar = cookies();
  for (const name of LAB_COOKIES) {
    const lab = await labSession(getDb(), jar.get(name)?.value);
    if (lab) return lab;
  }
  return null;
}
