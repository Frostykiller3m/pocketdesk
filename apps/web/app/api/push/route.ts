import { z } from "zod";
import { auth } from "@/lib/auth";
import { apiHandler } from "@/lib/http/api";
import { appDeps } from "@/lib/http/deps";
import { pushService } from "@/lib/workspaces/env";
import { ServiceError } from "@/lib/workspaces/service";

export const dynamic = "force-dynamic";

const invalid = () => new ServiceError("invalid", "Invalid push request");

/** Push status for this user: is the server set up, the VAPID public key, prefs, device count. */
export function GET(req: Request) {
  return apiHandler(req, appDeps, async (userId) => ({
    configured: pushService().configured,
    publicKey: process.env.VAPID_PUBLIC_KEY ?? null,
    prefs: await pushService().prefs(userId),
    devices: await pushService().devices(userId),
  }));
}

/** Subscribe this device. The client must confirm it's a personal device (never Lab mode). */
export async function POST(req: Request) {
  const body: unknown = await req.json().catch(() => null);
  return apiHandler(req, appDeps, async (userId) => {
    const parsed = z
      .object({ subscription: z.unknown(), personal: z.literal(true) })
      .safeParse(body);
    if (!parsed.success) throw invalid();
    if ((await auth())?.lab)
      throw new ServiceError("invalid", "No notifications on shared computers (Lab mode)");
    if (!pushService().configured)
      throw new ServiceError("conflict", "Push isn't set up on this server");
    await pushService()
      .subscribe(userId, parsed.data.subscription)
      .catch(() => {
        throw invalid();
      });
    return { devices: await pushService().devices(userId) };
  });
}

/** Unsubscribe one device (by endpoint) or, with { all: true }, every device. */
export async function DELETE(req: Request) {
  const body: unknown = await req.json().catch(() => null);
  return apiHandler(req, appDeps, async (userId) => {
    const parsed = z
      .union([z.object({ endpoint: z.string().max(2048) }), z.object({ all: z.literal(true) })])
      .safeParse(body);
    if (!parsed.success) throw invalid();
    if ("all" in parsed.data) await pushService().unsubscribeAll(userId);
    else await pushService().unsubscribe(userId, parsed.data.endpoint);
    return undefined;
  });
}

/** Per-type toggles. */
export async function PATCH(req: Request) {
  const body: unknown = await req.json().catch(() => null);
  return apiHandler(req, appDeps, async (userId) =>
    pushService()
      .setPrefs(userId, body)
      .catch(() => {
        throw invalid();
      }),
  );
}
