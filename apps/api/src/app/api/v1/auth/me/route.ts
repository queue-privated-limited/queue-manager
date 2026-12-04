import { NextResponse } from "next/server";
import { UpdateProfileRequestSchema, type ProfileDto } from "@qm/shared";
import { requireAuth } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";

const PROFILE_SELECT = {
  id: true,
  name: true,
  email: true,
  role: true,
  phone: true,
  deletedAt: true,
  serviceProfile: {
    select: { organizationId: true, organization: { select: { name: true } } },
  },
} as const;

type ProfileRow = {
  id: string;
  name: string;
  email: string;
  role: ProfileDto["role"];
  phone: string | null;
  serviceProfile: { organizationId: string; organization: { name: string } | null } | null;
};

function toProfile(user: ProfileRow): ProfileDto {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    phone: user.phone,
    organizationId: user.serviceProfile?.organizationId ?? null,
    organizationName: user.serviceProfile?.organization?.name ?? null,
  };
}

/** The caller's own profile, read from the database (the token carries no name or phone). */
export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;

  const user = await getPrisma().user.findUnique({
    where: { id: auth.user.sub },
    select: PROFILE_SELECT,
  });
  if (!user || user.deletedAt) {
    return apiError(401, "UNAUTHORIZED", "User account not found");
  }

  return NextResponse.json({ user: toProfile(user as ProfileRow) }, { status: 200 });
}

/** Self-service profile update (QM-31). Only the caller's own phone is editable. */
export async function PATCH(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, UpdateProfileRequestSchema);
  if (!body.ok) return body.response;

  const prisma = getPrisma();
  const existing = await prisma.user.findUnique({
    where: { id: auth.user.sub },
    select: { id: true, deletedAt: true },
  });
  if (!existing || existing.deletedAt) {
    return apiError(401, "UNAUTHORIZED", "User account not found");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const user = await tx.user.update({
      where: { id: auth.user.sub },
      data: { phone: body.data.phone },
      select: PROFILE_SELECT,
    });
    // Never log the phone itself (PII); the audit trail records that it changed.
    await tx.auditLog.create({
      data: {
        actorId: auth.user.sub,
        action: "PROFILE_PHONE_UPDATED",
        entityType: "User",
        entityId: auth.user.sub,
      },
    });
    return user;
  });

  return NextResponse.json({ user: toProfile(updated as ProfileRow) }, { status: 200 });
}
