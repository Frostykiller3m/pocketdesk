import { checkCommand, type CommandFlag } from "@pocketdesk/core";

/** Agent-specific risky patterns on top of the repo-setup denylist. */
const AGENT_RULES: { rule: string; message: string; re: RegExp }[] = [
  {
    rule: "recursive-delete",
    message: "Deletes folders recursively",
    re: /\brm\s+(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b/,
  },
  { rule: "find-delete", message: "Deletes files found by find", re: /\bfind\b[^|;&]*\s-delete\b/ },
  {
    rule: "git-history",
    message: "Rewrites or discards git history/changes",
    re: /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|push\s+(-f|--force)|checkout\s+--\s+\.|restore\s+\.)/,
  },
  { rule: "git-push", message: "Pushes code to a remote", re: /\bgit\s+push\b/ },
  { rule: "vault-read", message: "Reads the vault secrets file", re: /\/run\/pocketdesk/ },
  {
    rule: "disk-wipe",
    message: "Overwrites or formats a disk",
    re: /\b(dd\s+[^|;&]*of=|mkfs|shred)\b/,
  },
];

export function agentRisk(command: string): CommandFlag[] {
  const flags = [...checkCommand(command)];
  for (const r of AGENT_RULES)
    if (r.re.test(command)) flags.push({ rule: r.rule, message: r.message });
  const seen = new Set<string>();
  return flags.filter((f) => (seen.has(f.message) ? false : (seen.add(f.message), true)));
}
