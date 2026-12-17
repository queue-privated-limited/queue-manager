import { QueueDayRequestSchema } from "@qm/shared";
import type { AccessTokenPayload } from "@/lib/auth/jwt";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationOwner, verifyLocationStaffAccess } from "@/lib/queue/access";

/**
 * Declarations several routes share with the route pipeline (QM-190). Each access step returns the
 * location or `null`, which the pipeline answers like an unknown location (QM-130).
 */

/** A desk route whose body names its location: the location, if the caller works there. */
export const staffLocationAccess = {
  notFound: "LOCATION_NOT_FOUND",
  load: async ({ user, body }: { user: AccessTokenPayload; body: { locationId: string } }) => {
    const access = await verifyLocationStaffAccess(getPrisma(), user, body.locationId);
    return access.ok ? access.location : null;
  },
} as const;

/** A route on `/locations/[id]`: the location, if the caller's organization owns it. */
export const ownedLocationAccess = {
  notFound: "LOCATION_NOT_FOUND",
  load: async ({ user, params }: { user: AccessTokenPayload; params: { id: string } }) => {
    const access = await verifyLocationOwner(getPrisma(), user, params.id);
    return access.ok ? access.location : null;
  },
} as const;

/**
 * Close day and Reopen (QM-67) share one declaration, including one rate-limit bucket, so closing
 * and reopening count against the same budget.
 */
export const queueDayRoute = {
  roles: ["OPERATOR", "SERVICE_PROVIDER"],
  rateLimit: { by: "user+ip", prefix: "queue-day", limit: 30, windowMs: 60_000, message: "Too many close or reopen requests" },
  body: QueueDayRequestSchema,
  access: staffLocationAccess,
} as const;

/** Listing and removing a location's operators (QM-67) share one declaration and one budget. */
export const operatorsRoute = {
  roles: ["SERVICE_PROVIDER"],
  rateLimit: { by: "user+ip", prefix: "operators", limit: 60, windowMs: 60_000, message: "Too many requests. Wait a minute, then try again." },
  params: ["id"],
  access: ownedLocationAccess,
} as const;
