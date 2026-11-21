import { spawn } from "node:child_process";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs a host command. `input` is written to stdin and never appears in argv, so secrets passed
 * this way don't show up in `ps` or logs.
 */
export type Runner = (cmd: string, args: string[], opts?: { input?: Buffer }) => Promise<RunResult>;

export function makeRunner(opts: { sudo?: boolean } = {}): Runner {
  return (cmd, args, { input } = {}) =>
    new Promise((resolve, reject) => {
      const [bin, argv] = opts.sudo ? ["sudo", ["-n", cmd, ...args]] : [cmd, args];
      const child = spawn(bin, argv, { stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
      child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
      if (input) child.stdin.end(input);
      else child.stdin.end();
    });
}

export class CommandError extends Error {
  constructor(
    readonly cmd: string,
    readonly code: number,
    /** Never contains secrets: those only go to stdin. */
    readonly stderr: string,
  ) {
    super(`${cmd} failed with exit code ${code}`);
  }
}

export async function must(
  run: Runner,
  cmd: string,
  args: string[],
  input?: Buffer,
): Promise<RunResult> {
  const r = await run(cmd, args, { input });
  if (r.code !== 0) throw new CommandError(cmd, r.code, r.stderr.slice(0, 500));
  return r;
}
