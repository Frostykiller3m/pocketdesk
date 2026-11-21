/** Next.js startup hook. Node-only code lives in instrumentation-node.ts (kept out of the edge build). */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startReaper } = await import("./instrumentation-node");
    await startReaper();
  }
}
