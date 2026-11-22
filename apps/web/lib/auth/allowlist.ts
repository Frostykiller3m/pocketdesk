/**
 * Invite-only sign-in (for a public demo): ALLOWED_EMAILS="ana@x.com,@uni.edu". Exact addresses
 * or whole domains (leading @). Empty = anyone can sign in.
 */
export function isAllowedEmail(
  email: string | null | undefined,
  list = process.env.ALLOWED_EMAILS,
): boolean {
  const entries = (list ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (entries.length === 0) return true;
  const e = (email ?? "").trim().toLowerCase();
  if (!e.includes("@")) return false;
  const domain = e.slice(e.lastIndexOf("@"));
  return entries.some((x) => (x.startsWith("@") ? domain === x : e === x));
}
