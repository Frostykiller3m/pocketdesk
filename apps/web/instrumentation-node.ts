/** Node-only startup: runs the idle / max-runtime reaper once a minute. */
export async function startReaper() {
  if (process.env.REAPER === "0") return;
  const { getDb } = await import("./lib/db/client");
  const { reap, warnBeforeStop, pollSetups, DEFAULT_LIMITS } =
    await import("./lib/workspaces/reaper");
  const { workspaceService, pushService } = await import("./lib/workspaces/env");
  const limits = {
    idleMs: Number(process.env.IDLE_MINUTES ?? 30) * 60_000 || DEFAULT_LIMITS.idleMs,
    maxRuntimeMs:
      Number(process.env.MAX_RUNTIME_HOURS ?? 8) * 3_600_000 || DEFAULT_LIMITS.maxRuntimeMs,
  };
  const everyMs = Number(process.env.REAPER_INTERVAL_SECONDS ?? 60) * 1000;
  let running = false;
  const tick = async () => {
    if (running || !process.env.DATABASE_URL) return;
    running = true;
    try {
      await pollSetups(getDb(), workspaceService());
      await warnBeforeStop(getDb(), pushService(), new Date(), limits);
      const stopped = await reap(getDb(), workspaceService(), new Date(), limits);
      for (const s of stopped) console.warn(`[pocketdesk] stopped ${s.id} (${s.reason})`);
    } catch (err) {
      console.error("[pocketdesk] reaper failed", err);
    } finally {
      running = false;
    }
  };
  setInterval(() => void tick(), everyMs).unref();
}
