/**
 * Removes secrets from session activity before it leaves the server for Claude. Known token
 * formats, private keys, credentials in URLs and key=value pairs, long high-entropy strings,
 * and every vault secret value of the user.
 */
const PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{10,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /(?<=:\/\/[^\s:/@]+:)[^\s@/]+(?=@)/g, // password in a URL
  /(?<=\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\s*[=:]\s*["']?)[^\s"']+/gi,
  /(?<=--(password|token|api-key)[ =])[^\s]+/gi,
];
const HIGH_ENTROPY = /\b[A-Za-z0-9+/_=-]{32,}\b/g;

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

export function scrubSecrets(text: string, knownSecrets: string[] = []): string {
  let out = text;
  for (const v of knownSecrets.filter((x) => x.length >= 4).sort((a, b) => b.length - a.length)) {
    out = out.split(v).join("[redacted]");
  }
  for (const re of PATTERNS) out = out.replace(re, "[redacted]");
  // Long random-looking strings (keys, tokens). Hex commit ids (40 hex) and paths are left alone.
  out = out.replace(HIGH_ENTROPY, (m) =>
    /^[0-9a-f]{40}$/.test(m) || m.includes("/") || entropy(m) < 4.2 ? m : "[redacted]",
  );
  return out;
}
