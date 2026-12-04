import { NextResponse } from "next/server";
import { InviteOperatorRequestSchema } from "@qm/shared";
import { hashPassword } from "@/lib/auth/password";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`auth:invite:${ip}`, 20, 60_000);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many invite attempts");
  }

  const auth = await requireRole(request, ["SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, InviteOperatorRequestSchema);
  if (!body.ok) return body.response;

  const { locationId, name, email, temporaryPassword } = body.data;
  const prisma = getPrisma();

  const location = await prisma.serviceLocation.findUnique({
    where: { id: locationId },
  });

  if (!location || location.deletedAt) {
    return apiError(404, "LOCATION_NOT_FOUND", "Service location not found");
  }

  if (
    !auth.user.organizationId ||
    location.organizationId !== auth.user.organizationId
  ) {
    return apiError(
      403,
      "FORBIDDEN",
      "You do not own this service location",
    );
  }

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && existing.deletedAt) {
    return apiError(409, "ACCOUNT_DELETED", "Cannot invite a deactivated account");
  }
  if (existing && existing.role !== "OPERATOR") {
    return apiError(
      409,
      "ROLE_CONFLICT",
      "Email already belongs to a non-operator account",
    );
  }

  const passwordHash = existing ? null : await hashPassword(temporaryPassword);

  const operator = await prisma.$transaction(async (tx) => {
    const user =
      existing ??
      (await tx.user.create({
        data: {
          name,
          email,
          passwordHash: passwordHash!,
          role: "OPERATOR",
        },
      }));

    await tx.locationOperator.upsert({
      where: {
        locationId_userId: { locationId, userId: user.id },
      },
      update: { isActive: true },
      create: {
        locationId,
        userId: user.id,
        isActive: true,
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: auth.user.sub,
        action: "OPERATOR_INVITED",
        entityType: "LocationOperator",
        entityId: `${locationId}:${user.id}`,
        metadata: { email, locationId },
      },
    });

    return user;
  });

  return NextResponse.json(
    {
      operator: {
        id: operator.id,
        name: operator.name,
        email: operator.email,
        role: operator.role,
        locationId,
      },
    },
    { status: 201 },
  );
}
