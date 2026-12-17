import { QUEUE_STREAM_MAX_LOCATIONS } from "@qm/shared";
import type { AccessTokenPayload } from "@/lib/auth/jwt";
import { apiError } from "@/lib/http";
import { VISITOR_VISIBLE_LOCATION } from "@/lib/locations/visibility";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { subscribeQueueUpdates, subscribeStaffAccessRevoked } from "@/lib/queue/events";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

const HEARTBEAT_INTERVAL_MS = 25_000;
/**
 * Bytes of padding sent ahead of the first event (QM-107). Browsers reach the API over HTTP/3
 * through a proxy, and on that path the small frames after `connected` were held back until
 * about 15 seconds into the stream, so the first update arrived late (curl over HTTP/2 was not
 * affected). With the stream opened by 8 KB the next frame arrived in 0.4 seconds, in one run on
 * dev with this one size. It is a server-sent-events comment, which the app's parser ignores.
 * It only helps while the response is sent as is: the `no-transform` header below matters,
 * because compressed, the padding is a few bytes.
 */
const STREAM_PADDING_BYTES = 8192;
const STREAM_PADDING = `: ${" ".repeat(STREAM_PADDING_BYTES)}\n\n`;

/**
 * How often an open staff stream checks that its user may still see the location (QM-67). A
 * removal on this server ends the stream at once (`publishStaffAccessRevoked`); this check covers
 * every other way access can end, such as a removal handled by another server or a deleted location.
 */
const ACCESS_RECHECK_INTERVAL_MS = HEARTBEAT_INTERVAL_MS;

/** The locations a stream may follow; `locationId` is the first, a staff stream's only one. */
interface StreamLocations {
  locationIds: string[];
  locationId: string;
}

export const GET = defineRoute({
  roles: ["USER", "OPERATOR", "SERVICE_PROVIDER"],
  rateLimit: { by: "user+ip", prefix: "queue-stream", limit: 30, windowMs: 60_000, message: "Too many stream connections" },
  access: {
    // A location the caller can't see answers like an unknown one (QM-81, QM-130).
    notFound: "LOCATION_NOT_FOUND",
    load: ({ user, request }) => streamLocations(user, request),
  },
  handler: openStream,
});

async function streamLocations(user: AccessTokenPayload, request: Request): Promise<StreamLocations | Response | null> {
  const url = new URL(request.url);
  const requested = [
    ...new Set(
      url.searchParams
        .getAll("locationId")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
  const firstRequested = requested[0];
  if (firstRequested === undefined) {
    return apiError(
      400,
      "VALIDATION_ERROR",
      "locationId query parameter is required",
    );
  }

  const isStaff = user.role !== "USER";
  // A visitor may hold tickets at several clinics, so their one stream may name each (QM-90).
  // The desk runs one location at a time, and the staff checks below are for that one.
  if (requested.length > (isStaff ? 1 : QUEUE_STREAM_MAX_LOCATIONS)) {
    return apiError(
      400,
      "VALIDATION_ERROR",
      isStaff
        ? "A staff stream takes one locationId"
        : `A stream takes at most ${QUEUE_STREAM_MAX_LOCATIONS} locationId values`,
    );
  }

  const prisma = getPrisma();
  if (!isStaff) {
    // Each location gets the check a single one always got, in one query. One that is gone has
    // no updates to send, so it is left out instead of costing the visitor the updates of the
    // others. The order asked for is kept. QM-81: a clinic that isn't approved is left out the
    // same way, so a visitor can't tell it from a missing one.
    // Accepted risk (QM-81): a stream opened before a suspension keeps its counts until it reconnects.
    const found = await prisma.serviceLocation.findMany({
      where: { id: { in: requested }, ...VISITOR_VISIBLE_LOCATION },
      select: { id: true },
    });
    const existing = new Set(found.map((location) => location.id));
    const locationIds = requested.filter((id) => existing.has(id));
    const firstFound = locationIds[0];
    return firstFound === undefined ? null : { locationIds, locationId: firstFound };
  }
  const access = await verifyLocationStaffAccess(prisma, user, firstRequested);
  return access.ok ? { locationIds: [firstRequested], locationId: firstRequested } : null;
}

async function openStream({ user, request, resource: { locationIds, locationId } }: RouteInput<unknown, StreamLocations>) {
  const prisma = getPrisma();
  const isStaff = user.role !== "USER";
  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let accessRecheck: ReturnType<typeof setInterval> | null = null;
      let unsubscribes: Array<() => void> = [];
      let unsubscribeRevoked: (() => void) | null = null;

      const closeAll = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        if (accessRecheck) clearInterval(accessRecheck);
        for (const unsubscribe of unsubscribes) unsubscribe();
        unsubscribes = [];
        unsubscribeRevoked?.();
        request.signal.removeEventListener("abort", closeAll);
      };

      const send = (event: string, data: unknown, prefix = "") => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`${prefix}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          closeAll();
        }
      };

      cleanup = closeAll;

      // Ends the response. `revoked` says the user may no longer see this location; without it
      // the stream just ends and the client's reconnect gets the real answer.
      const end = (revoked: boolean) => {
        if (closed) return;
        if (revoked) send("access.revoked", { locationId });
        closeAll();
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      };

      if (request.signal.aborted) {
        closeAll();
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
        return;
      }

      // One chunk: the padding, then the event.
      send("connected", { locationId, locationIds }, STREAM_PADDING);

      unsubscribes = locationIds.map((id) =>
        subscribeQueueUpdates(id, (event) => {
          send("queue.updated", event);
        }),
      );

      heartbeat = setInterval(() => {
        send("ping", { timestamp: new Date().toISOString() });
      }, HEARTBEAT_INTERVAL_MS);

      if (isStaff) {
        unsubscribeRevoked = subscribeStaffAccessRevoked(locationId, (userId) => {
          if (userId === user.sub) end(true);
        });
        accessRecheck = setInterval(() => {
          verifyLocationStaffAccess(prisma, user, locationId).then(
            (access) => {
              if (!access.ok) end(true);
            },
            // Fails closed: access couldn't be confirmed, which is not the same as revoked.
            () => end(false),
          );
        }, ACCESS_RECHECK_INTERVAL_MS);
      }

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
