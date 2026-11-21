/** Small in-memory fixed-window limiter (one web process; the host is a single box). */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** True if allowed (and counts the hit). */
  take(key: string): boolean {
    const t = this.now();
    const h = this.hits.get(key);
    if (!h || h.reset <= t) {
      if (this.hits.size > 10_000) this.hits.clear();
      this.hits.set(key, { n: 1, reset: t + this.windowMs });
      return true;
    }
    if (h.n >= this.limit) return false;
    h.n++;
    return true;
  }
}

/** Client IP as seen by Caddy (it sets X-Forwarded-For; we trust only the last hop). */
export function clientIp(req: Request): string | null {
  const xff = req.headers.get("x-forwarded-for");
  return xff ? (xff.split(",").pop()?.trim() ?? null) : null;
}
