/**
 * Magic-link delivery. Free setup: no email service is required in dev — the link is printed to the
 * server console. In production, set EMAIL_DEV_LOG=1 only on a private single-user host; otherwise
 * magic links stay disabled until an SMTP sender is added.
 */
export interface VerificationParams {
  identifier: string;
  url: string;
}

export function emailSignInEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== "production" || env.EMAIL_DEV_LOG === "1";
}

export async function sendVerificationRequest(
  params: VerificationParams,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (!emailSignInEnabled(env)) {
    throw new Error("Email sign-in is not configured on this server");
  }
  console.warn(`\n[pocketdesk] Magic sign-in link for ${params.identifier}:\n${params.url}\n`);
}
