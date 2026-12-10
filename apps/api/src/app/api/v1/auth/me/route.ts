import { NextResponse } from "next/server";
import { DeleteAccountRequestSchema, ReviewReasonCodeSchema, UpdateProfileRequestSchema, type ProfileDto } from "@qm/shared";
import { deleteAccountData } from "@/lib/account/deleteAccount";
import { verifyPassword } from "@/lib/auth/password";
import { notifyTurnApproachingAfterResponse } from "@/lib/notifications/after-response";
import { publishQueueUpdate } from "@/lib/queue/events";
import { requireAuth } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import type { Prisma } from "../../../../../../generated/prisma/client";

const PROFILE_SELECT = {
  id: true,
  name: true,
  email: true,
  role: true,
  phone: true,
  deletedAt: true,
  serviceProfile: {
    select: {
      organizationId: true,
      organization: { select: { name: true, reviewStatus: true, reviewReasonCode: true, reviewNote: true } },
    },
  },
  // QM-81: an operator sees whether the clinic they work for is under review, nothing more.
  operatorOrganization: { select: { reviewStatus: true } },
} as const;

type ProfileRow = Prisma.UserGetPayload<{ select: typeof PROFILE_SELECT }>;

function toProfile(user: ProfileRow): ProfileDto {
  const ownOrganization = user.serviceProfile?.organization;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    phone: user.phone,
    organizationId: user.serviceProfile?.organizationId ?? null,
    organizationName: ownOrganization?.name ?? null,
    // QM-81: the review status for the owner and the clinic's operators; the founder's reason and
    // note go to the owner only.
    organizationReviewStatus:
      ownOrganization?.reviewStatus ?? (user.role === "OPERATOR" ? user.operatorOrganization?.reviewStatus : null) ?? null,
    ...(ownOrganization
      ? {
          reviewReasonCode: ReviewReasonCodeSchema.safeParse(ownOrganization.reviewReasonCode).data ?? null,
          reviewNote: ownOrganization.reviewNote,
        }
      : {}),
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

  return NextResponse.json({ user: toProfile(user) }, { status: 200 });
}

/** Self-service profile update (QM-31). Only the caller's own phone is editable. */
export async function PATCH(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;

  // /auth/* writes are rate limited (System-Architecture.md). Keyed on the verified user,
  // so the limit follows the account rather than the network (QM-34).
  const limit = checkRateLimit(`auth:me:patch:${auth.user.sub}`, 10, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many profile updates. Try again in a minute.");
  }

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

  return NextResponse.json({ user: toProfile(updated) }, { status: 200 });
}

/**
 * Self-service account deletion (QM-50, Google Play policy). The caller re-enters their
 * password. Visitors and front-desk staff can delete themselves; clinic owners are asked to
 * email, because deleting an owner would orphan their clinic, its locations and staff.
 */
export async function DELETE(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;

  // Keyed on the verified user (QM-34): caps password guesses on a stolen access token.
  const limit = checkRateLimit(`auth:me:delete:${auth.user.sub}`, 5, 15 * 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many attempts. Try again in 15 minutes.");
  }

  const body = await parseJsonBody(request, DeleteAccountRequestSchema);
  if (!body.ok) return body.response;

  const prisma = getPrisma();
  const user = await prisma.user.findUnique({
    where: { id: auth.user.sub },
    select: { id: true, role: true, passwordHash: true, deletedAt: true },
  });
  if (!user || user.deletedAt) {
    return apiError(401, "UNAUTHORIZED", "User account not found");
  }

  if (!(await verifyPassword(body.data.password, user.passwordHash))) {
    return apiError(403, "PASSWORD_INCORRECT", "That password isn't right.");
  }

  if (user.role === "SERVICE_PROVIDER") {
    return apiError(
      403,
      "OWNER_DELETION_BY_EMAIL",
      "Clinic owner accounts are deleted by request, so your clinic and staff aren't cut off. Email us to delete it.",
    );
  }

  const result = await prisma.$transaction((tx) => deleteAccountData(tx, user.id));

  // Same as a normal cancel: refresh live views and alert whoever is now near the front.
  for (const queue of result.affectedQueues) {
    publishQueueUpdate(queue.locationId, "cancelled");
    notifyTurnApproachingAfterResponse(prisma, queue.locationId, queue.queueDate);
  }
  return NextResponse.json({ deleted: true }, { status: 200 });
}
