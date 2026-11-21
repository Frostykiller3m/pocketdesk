import { POLL_COOKIE, qrErrorResponse, qrService, readCookie } from "@/lib/auth/qr-env";
import type { QrStatus } from "@/lib/auth/qr";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Lab computer: Server-Sent Events with the request status until it's decided or expires. */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  const secret = readCookie(req, POLL_COOKIE);
  let first: QrStatus;
  try {
    first = await qrService().status(params.id, secret);
  } catch (err) {
    return qrErrorResponse(err);
  }
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (s: QrStatus) => controller.enqueue(enc.encode(`event: status\ndata: ${s}\n\n`));
      let status = first;
      send(status);
      const deadline = Date.now() + 6 * 60_000;
      while (status === "pending" && !req.signal.aborted && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 500));
        const next = await qrService()
          .status(params.id, secret)
          .catch(() => "expired" as const);
        if (next !== status) send((status = next));
        else controller.enqueue(enc.encode(`: ping\n\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
