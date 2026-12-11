import type { NextResponse } from "next/server";
import type { Prisma, PrismaClient, ServiceLocation } from "../../../generated/prisma/client";
import type { AccessTokenPayload } from "@/lib/auth/jwt";
import { apiError } from "@/lib/http";

export type LocationAccessResult =
  | { ok: true; location: ServiceLocation }
  | { ok: false; response: NextResponse };

/**
 * The owner check's result. A refusal also says why, for the audit log only (QM-104): the
 * response is the same either way.
 */
export type LocationOwnerResult =
  | { ok: true; location: ServiceLocation }
  | { ok: false; response: NextResponse; refusal: "LOCATION_NOT_FOUND" | "FORBIDDEN" };

/**
 * QM-130: every refusal, whether the location doesn't exist or isn't the caller's to manage, gets
 * this one answer, so a signed-in owner or operator can't tell which location ids exist. Visitor
 * paths answer a clinic that isn't approved the same way (QM-81).
 */
export function locationNotFound(): NextResponse {
  return apiError(404, "LOCATION_NOT_FOUND", "Service location not found");
}

const refused = (): LocationAccessResult => ({ ok: false, response: locationNotFound() });

function owns(user: AccessTokenPayload, location: ServiceLocation): boolean {
  return user.role === "SERVICE_PROVIDER" && !!user.organizationId && location.organizationId === user.organizationId;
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
 * Another clinic's location answers like an unknown one (QM-130).
 */
export async function verifyLocationOwner(
  prisma: PrismaClient,
  user: AccessTokenPayload,
  locationId: string,
): Promise<LocationOwnerResult> {
  const location = await findLocation(prisma, locationId);
  if (!location) return { ok: false, response: locationNotFound(), refusal: "LOCATION_NOT_FOUND" };
  if (!owns(user, location)) return { ok: false, response: locationNotFound(), refusal: "FORBIDDEN" };
  return { ok: true, location };
}

/**
 * Verifies that an authenticated OPERATOR is actively assigned to `locationId`,
 * or an authenticated SERVICE_PROVIDER owns the location's organization.
 * An operator removed from the location (`isActive: false`) is refused straight away,
 * whatever their access token says (QM-67).
 * QM-130: a location the caller can't manage answers exactly like an unknown one, after the same
 * single query, so neither the answer nor the number of queries tells them apart.
 */
export async function verifyLocationStaffAccess(
  prisma: PrismaClient,
  user: AccessTokenPayload,
  locationId: string,
): Promise<LocationAccessResult> {
  if (user.role === "SERVICE_PROVIDER") {
    const location = await findLocation(prisma, locationId);
    return location && owns(user, location) ? { ok: true, location } : refused();
  }

  if (user.role === "OPERATOR") {
    // `workingAssignmentWhere` already requires a location that isn't deleted.
    const assignment = await prisma.locationOperator.findFirst({
      where: { locationId, ...workingAssignmentWhere(user.sub) },
      include: { location: true },
    });
    return assignment ? { ok: true, location: assignment.location } : refused();
  }

  return refused();
}
