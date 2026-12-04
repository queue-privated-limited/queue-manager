import type { NextResponse } from "next/server";
import type { PrismaClient, ServiceLocation } from "../../../generated/prisma/client";
import type { AccessTokenPayload } from "@/lib/auth/jwt";
import { apiError } from "@/lib/http";

export type LocationAccessResult =
  | { ok: true; location: ServiceLocation }
  | { ok: false; response: NextResponse };

/**
 * Verifies that an authenticated OPERATOR is actively assigned to `locationId`,
 * or an authenticated SERVICE_PROVIDER owns the location's organization.
 */
export async function verifyLocationStaffAccess(
  prisma: PrismaClient,
  user: AccessTokenPayload,
  locationId: string,
): Promise<LocationAccessResult> {
  const location = await prisma.serviceLocation.findFirst({
    where: { id: locationId, deletedAt: null },
  });

  if (!location) {
    return {
      ok: false,
      response: apiError(404, "LOCATION_NOT_FOUND", "Service location not found"),
    };
  }

  if (user.role === "SERVICE_PROVIDER") {
    if (!user.organizationId || location.organizationId !== user.organizationId) {
      return {
        ok: false,
        response: apiError(403, "FORBIDDEN", "You do not own this service location"),
      };
    }
    return { ok: true, location };
  }

  if (user.role === "OPERATOR") {
    const assignment = await prisma.locationOperator.findFirst({
      where: {
        locationId,
        userId: user.sub,
        isActive: true,
      },
    });
    if (!assignment) {
      return {
        ok: false,
        response: apiError(
          403,
          "FORBIDDEN",
          "You are not assigned to this service location",
        ),
      };
    }
    return { ok: true, location };
  }

  return {
    ok: false,
    response: apiError(403, "FORBIDDEN", "Insufficient role permissions"),
  };
}
