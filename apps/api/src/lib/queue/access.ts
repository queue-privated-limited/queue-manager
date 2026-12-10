import type { NextResponse } from "next/server";
import type { Prisma, PrismaClient, ServiceLocation } from "../../../generated/prisma/client";
import type { AccessTokenPayload } from "@/lib/auth/jwt";
import { apiError } from "@/lib/http";

export type LocationAccessResult =
  | { ok: true; location: ServiceLocation }
  | { ok: false; response: NextResponse };

// Accepted risk (QM-81, ADR-007): staff routes answer 403 for another clinic's location and 404
// for one that doesn't exist, so a signed-in owner can tell ids apart. Visitor paths can't (they
// answer an unapproved clinic like an unknown id). Fixed separately: QM-130.
const notFound = (): LocationAccessResult => ({
  ok: false,
  response: apiError(404, "LOCATION_NOT_FOUND", "Service location not found"),
});

const forbidden = (message: string): LocationAccessResult => ({
  ok: false,
  response: apiError(403, "FORBIDDEN", message),
});

function ownerAccess(user: AccessTokenPayload, location: ServiceLocation): LocationAccessResult {
  if (user.role !== "SERVICE_PROVIDER" || !user.organizationId || location.organizationId !== user.organizationId) {
    return forbidden("You do not own this service location");
  }
  return { ok: true, location };
}

function findLocation(prisma: PrismaClient, locationId: string): Promise<ServiceLocation | null> {
  return prisma.serviceLocation.findFirst({ where: { id: locationId, deletedAt: null } });
}

/**
 * The assignments that let an operator work (QM-67): active, at a location that still exists, and
 * at a location of the organization their account belongs to. The last part means a stray
 * assignment row can never open another clinic's queue. An account whose owner was never
 * recorded (older rows) is judged on the assignment alone.
 */
export function workingAssignmentWhere(userId: string) {
  return {
    userId,
    isActive: true,
    location: { deletedAt: null },
    OR: [
      { user: { operatorOrganizationId: null } },
      { location: { organization: { operatorAccounts: { some: { id: userId } } } } },
    ],
  } satisfies Prisma.LocationOperatorWhereInput;
}

/**
 * The same rule seen from a location: the assignments whose operator can work there. Used for
 * the provider's list of a location's operators, so it never shows someone who has no access.
 */
export function workingOperatorsWhere(location: { id: string; organizationId: string }) {
  return {
    locationId: location.id,
    isActive: true,
    location: { deletedAt: null },
    user: {
      deletedAt: null,
      OR: [{ operatorOrganizationId: null }, { operatorOrganizationId: location.organizationId }],
    },
  } satisfies Prisma.LocationOperatorWhereInput;
}

/**
 * Verifies that the caller is the SERVICE_PROVIDER whose organization owns `locationId`.
 * For what only the owner may do, such as managing the location's operators (QM-67).
 */
export async function verifyLocationOwner(
  prisma: PrismaClient,
  user: AccessTokenPayload,
  locationId: string,
): Promise<LocationAccessResult> {
  const location = await findLocation(prisma, locationId);
  return location ? ownerAccess(user, location) : notFound();
}

/**
 * Verifies that an authenticated OPERATOR is actively assigned to `locationId`,
 * or an authenticated SERVICE_PROVIDER owns the location's organization.
 * An operator removed from the location (`isActive: false`) is refused straight away,
 * whatever their access token says (QM-67).
 */
export async function verifyLocationStaffAccess(
  prisma: PrismaClient,
  user: AccessTokenPayload,
  locationId: string,
): Promise<LocationAccessResult> {
  const location = await findLocation(prisma, locationId);
  if (!location) return notFound();

  if (user.role === "SERVICE_PROVIDER") return ownerAccess(user, location);

  if (user.role === "OPERATOR") {
    const assignment = await prisma.locationOperator.findFirst({
      where: { locationId, ...workingAssignmentWhere(user.sub) },
    });
    if (!assignment) return forbidden("You are not assigned to this service location");
    return { ok: true, location };
  }

  return forbidden("Insufficient role permissions");
}
