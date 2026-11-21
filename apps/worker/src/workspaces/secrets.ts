/**
 * Workspace secrets: written after start into /run/pocketdesk (a 0700 tmpfs owned by the
 * workspace user), never passed as Docker env (Docker stores container env in plain text in its
 * config on disk and shows it in `docker inspect`).
 *   /run/pocketdesk/env            `export NAME='value'` lines, sourced from ~/.bashrc
 *   /run/pocketdesk/secrets/NAME   one file per secret (for apps that read files)
 */
export const SECRET_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
export const RESERVED_NAMES = new Set([
  "HOME",
  "PATH",
  "USER",
  "SHELL",
  "PWD",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "BASH_ENV",
  "ENV",
]);
export const MAX_SECRETS = 50;
export const MAX_SECRET_BYTES = 4096;
export const RUN_DIR = "/run/pocketdesk";
export const BASHRC_HOOK = `[ -f ${RUN_DIR}/env ] && . ${RUN_DIR}/env # pocketdesk-secrets`;

export function isValidSecretName(name: string): boolean {
  return SECRET_NAME.test(name) && !RESERVED_NAMES.has(name) && !name.startsWith("POCKETDESK_");
}

/** POSIX shell single-quote escaping: 'it'\''s' */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function envFile(secrets: Record<string, string>): string {
  return Object.entries(secrets)
    .map(([k, v]) => {
      if (!isValidSecretName(k)) throw new Error(`invalid secret name`);
      return `export ${k}=${shellQuote(v)}\n`;
    })
    .join("");
}

export type ExecWithInput = (workspaceId: string, cmd: string[], input?: Buffer) => Promise<number>;

/** Writes the secrets into a running workspace. Values travel on stdin only. */
export async function writeSecrets(
  exec: ExecWithInput,
  workspaceId: string,
  secrets: Record<string, string>,
): Promise<void> {
  const names = Object.keys(secrets);
  if (names.length === 0) return;
  const steps: [string[], Buffer | undefined][] = [
    [
      ["/bin/sh", "-c", `umask 077 && mkdir -p ${RUN_DIR}/secrets && cat > ${RUN_DIR}/env`],
      Buffer.from(envFile(secrets)),
    ],
    ...names.map((n): [string[], Buffer] => [
      ["/bin/sh", "-c", `umask 077 && cat > ${RUN_DIR}/secrets/${n}`],
      Buffer.from(secrets[n]!),
    ]),
    // Idempotent hook so terminals get the variables. Marked so the user can see what it is.
    [
      [
        "/bin/sh",
        "-c",
        `grep -qF 'pocketdesk-secrets' "$HOME/.bashrc" 2>/dev/null || echo '${BASHRC_HOOK}' >> "$HOME/.bashrc"`,
      ],
      undefined,
    ],
  ];
  for (const [cmd, input] of steps) {
    const code = await exec(workspaceId, cmd, input);
    if (code !== 0) throw new Error(`writing secrets failed (exit ${code})`);
  }
}
