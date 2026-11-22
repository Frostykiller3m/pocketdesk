/**
 * Flags shell commands that a repo (or a model reading a repo) should never get to run without a
 * human looking first. Not a sandbox: workspaces are isolated anyway. It's a review aid that
 * catches the common ways a malicious README tries to get code run or data out.
 */
export interface CommandFlag {
  rule: string;
  message: string;
}

const SECRETISH = String.raw`\$\{?[A-Z_]*(TOKEN|KEY|SECRET|PASSWORD|PASS|CREDENTIALS?)[A-Z_]*\}?`;

/** `curl … -o x.sh && sh x.sh`: a download saved to a file that the same command then runs. */
function downloadThenRun(command: string): boolean {
  const re = /\b(?:curl|wget)\b[^;&|]*?(?:\s-o\s*|\s-O\s+|\s--output[=\s]|>\s*)([^\s;&|]+)/g;
  for (const m of command.matchAll(re)) {
    const file = m[1]!.replace(/^["']|["']$/g, "");
    const base = file
      .split("/")
      .pop()!
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rest = command.slice(m.index! + m[0].length);
    const runs = new RegExp(
      String.raw`(\b(?:ba|z|da|k)?sh|\bsource|(?:^|[;&|\s])\.|\bpython3?|\bnode|\bperl|\bruby|\bchmod\s+\+?[0-7]*x?)\s+[^;&|]*${base}\b|\./${base}\b`,
    );
    if (runs.test(rest)) return true;
  }
  return false;
}

const RULES: { rule: string; message: string; re?: RegExp; test?: (c: string) => boolean }[] = [
  {
    rule: "pipe-to-shell",
    message: "Downloads code and runs it directly",
    re: /\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da|k|fi)?sh\b/i,
  },
  {
    rule: "pipe-to-shell",
    message: "Downloads code and runs it directly",
    re: /\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(python3?|node|perl|ruby)\b/i,
  },
  {
    rule: "pipe-to-shell",
    message: "Downloads code and runs it directly",
    re: /\b(ba)?sh\s+<\(\s*(curl|wget)\b/i,
  },
  {
    rule: "pipe-to-shell",
    message: "Runs downloaded code via eval",
    re: /\beval\s+["']?\$\(\s*(curl|wget)\b/i,
  },
  {
    rule: "pipe-to-shell",
    message: "Runs downloaded code (command substitution)",
    re: /\b(ba|z|da|k)?sh\s+-c\s+["']?(\$\(|`)\s*(curl|wget)\b/i,
  },
  {
    rule: "pipe-to-shell",
    message: "Downloads a script, then runs it",
    test: downloadThenRun,
  },
  {
    rule: "pipe-to-shell",
    message: "A script fetches code from the internet and runs it",
    re: /\b(exec|eval)\s*\([^)]*\b(urlopen|requests\.get|urllib|fetch|http\.get|https\.get)\b/,
  },
  {
    rule: "encoded-payload",
    message: "Decodes hidden content and runs it",
    re: /\bbase64\s+(-d|--decode)\b[^;&]*\|\s*(ba|z)?sh\b/i,
  },
  {
    rule: "privilege",
    message: "Tries to become root (sudo/su/doas)",
    re: /(^|[;&|(\s])(sudo|su|doas)\s/,
  },
  {
    rule: "destructive",
    message: "Deletes outside your home folder",
    re: /\brm\s+(--?[a-zA-Z-]*\s+)*(\/(?!home\/pocketdesk|tmp\/|scratch\/)|~\s*$|~\/\s*$|\$HOME\/?\s*$|\*\s*$)/,
  },
  {
    rule: "system-write",
    message: "Writes outside your home, /tmp or /scratch",
    re: />>?\s*\/(?!home\/pocketdesk|tmp\/|tmp\b|scratch\/|dev\/null)/,
  },
  {
    rule: "setuid",
    message: "Creates a setuid program",
    re: /\bchmod\s+([ugoa]*\+[a-z]*s|[0-7]?[4-7][0-7]{3})\b/,
  },
  {
    rule: "disable-security",
    message: "Turns off a security control",
    re: /\b(setenforce\s+0|ufw\s+disable|iptables\s+-F|systemctl\s+(stop|disable)|apparmor_parser\s+-R)\b/,
  },
  {
    rule: "reverse-shell",
    message: "Opens a remote shell",
    re: /(\/dev\/tcp\/|\bnc(at)?\s+(-\w+\s+)*-e\b|\bsocat\b.*\bexec:|\bmkfifo\b.*\bnc\b)/i,
  },
  {
    rule: "git-hijack",
    message: "Makes git run other programs (hooks, editor, ssh command)",
    re: /\bgit\s+config\s+(--global\s+|--system\s+)?(core\.(hooksPath|sshCommand|fsmonitor|editor|pager)|alias\.\S+\s+["']?!)/,
  },
  {
    rule: "crypto-miner",
    message: "Looks like a crypto miner",
    re: /\b(xmrig|minerd|cpuminer|ethminer|nbminer)\b|stratum\+tcp:\/\//i,
  },
  {
    rule: "credential-read",
    message: "Reads credential files",
    re: /(\.ssh\/|\.aws\/credentials|\.netrc|\.git-credentials|\/etc\/shadow|\/run\/pocketdesk\/(env|secrets))/,
  },
  {
    rule: "secret-exfiltration",
    message: "Sends a secret over the network",
    re: new RegExp(String.raw`\b(curl|wget|nc|ncat)\b[^;&]*${SECRETISH}`),
  },
  {
    rule: "secret-exfiltration",
    message: "Sends your environment over the network",
    re: /\b(env|printenv|set)\b\s*\|\s*(curl|wget|nc)\b/,
  },
];

export function checkCommand(command: string): CommandFlag[] {
  const flags: CommandFlag[] = [];
  for (const r of RULES) {
    if ((r.re ? r.re.test(command) : r.test!(command)) && !flags.some((f) => f.rule === r.rule))
      flags.push({ rule: r.rule, message: r.message });
  }
  return flags;
}

export function checkCommands(commands: string[]): { command: string; flags: CommandFlag[] }[] {
  return commands.map((command) => ({ command, flags: checkCommand(command) }));
}
