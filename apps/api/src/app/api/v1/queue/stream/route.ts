import { requireRole } from "@/lib/auth/rbac";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { subscribeQueueUpdates } from "@/lib/queue/events";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const HEARTBEAT_INTERVAL_MS = 25_000;

export async function GET(request: Request) {
  const auth = await requireRole(request, [
    "USER",
    "OPERATOR",
    "SERVICE_PROVIDER",
  ]);
  if (!auth.ok) return auth.response;

  const ip = getClientIp(request);
  const limit = checkRateLimit(`queue-stream:${auth.user.sub}:${ip}`, 30, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many stream connections");
  }

  const url = new URL(request.url);
  const locationId = url.searchParams.get("locationId")?.trim();
  if (!locationId) {
    return apiError(
      400,
      "VALIDATION_ERROR",
      "locationId query parameter is required",
    );
  }

  const prisma = getPrisma();
  if (auth.user.role === "USER") {
    const location = await prisma.serviceLocation.findFirst({
      where: { id: locationId, deletedAt: null },
      select: { id: true },
    });
    if (!location) {
      return apiError(404, "LOCATION_NOT_FOUND", "Service location not found");
    }
  } else {
    const access = await verifyLocationStaffAccess(prisma, auth.user, locationId);
    if (!access.ok) return access.response;
  }

  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: (() => void) | null = null;

      const closeAll = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        unsubscribe?.();
        request.signal.removeEventListener("abort", closeAll);
      };

      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          closeAll();
        }
      };

      cleanup = closeAll;

      if (request.signal.aborted) {
        closeAll();
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
        return;
      }

      send("connected", { locationId });

      unsubscribe = subscribeQueueUpdates(locationId, (event) => {
        send("queue.updated", event);
      });

      heartbeat = setInterval(() => {
        send("ping", { timestamp: new Date().toISOString() });
      }, HEARTBEAT_INTERVAL_MS);

      request.signal.addEventListener("abort", closeAll);
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
