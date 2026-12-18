import { NextResponse } from "next/server";
import {
  type AlertsAvailability,
  type DeleteAccountRequest,
  DeleteAccountRequestSchema,
  ReviewReasonCodeSchema,
  type UpdateProfileRequest,
  UpdateProfileRequestSchema,
  type ProfileDto,
} from "@qm/shared";
import { deleteAccountData } from "@/lib/account/deleteAccount";
import { verifyPassword } from "@/lib/auth/password";
import { notifyTurnApproachingAfterResponse } from "@/lib/notifications/after-response";
import { isSmsConfigured } from "@/lib/notifications/smsConfigured";
import { textAlertChannel } from "@/lib/notifications/textAlertGuard";
import { publishQueueUpdate } from "@/lib/queue/events";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";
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
export const GET = defineRoute({ roles: "any", handler: readProfile });

async function readProfile({ user: caller }: RouteInput) {
  const user = await getPrisma().user.findUnique({
    where: { id: caller.sub },
    select: PROFILE_SELECT,
  });
  if (!user || user.deletedAt) {
    return apiError(401, "UNAUTHORIZED", "User account not found");
  }

  // QM-212: the app shows its alerts switches only when SMS alerts can be sent. QM-222: and names
  // the one channel the dispatcher sends them on, so its copy promises only that channel.
  const alerts: AlertsAvailability = { sms: isSmsConfigured(), channel: textAlertChannel() };
  return NextResponse.json({ user: toProfile(user), alerts }, { status: 200 });
}

/** Self-service profile update (QM-31). Only the caller's own phone is editable. */
export const PATCH = defineRoute({
  roles: "any",
  // /auth/* writes are rate limited (System-Architecture.md). Keyed on the verified user,
  // so the limit follows the account rather than the network (QM-34).
  rateLimit: { by: "user", prefix: "auth:me:patch", limit: 10, windowMs: 60_000, message: "Too many profile updates. Try again in a minute." },
  body: UpdateProfileRequestSchema,
  handler: updateProfile,
});

async function updateProfile({ user: caller, body }: RouteInput<UpdateProfileRequest>) {
  const prisma = getPrisma();
  const existing = await prisma.user.findUnique({
    where: { id: caller.sub },
    select: { id: true, deletedAt: true },
  });
  if (!existing || existing.deletedAt) {
    return apiError(401, "UNAUTHORIZED", "User account not found");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const user = await tx.user.update({
      where: { id: caller.sub },
      data: { phone: body.phone },
      select: PROFILE_SELECT,
    });
    // Never log the phone itself (PII); the audit trail records that it changed.
    await tx.auditLog.create({
      data: {
        actorId: caller.sub,
        action: "PROFILE_PHONE_UPDATED",
        entityType: "User",
        entityId: caller.sub,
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
export const DELETE = defineRoute({
  roles: "any",
  // Keyed on the verified user (QM-34): caps password guesses on a stolen access token.
  rateLimit: { by: "user", prefix: "auth:me:delete", limit: 5, windowMs: 15 * 60_000, message: "Too many attempts. Try again in 15 minutes." },
  body: DeleteAccountRequestSchema,
  handler: deleteAccount,
});

async function deleteAccount({ user: caller, body }: RouteInput<DeleteAccountRequest>) {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({
    where: { id: caller.sub },
    select: { id: true, role: true, passwordHash: true, deletedAt: true },
  });
  if (!user || user.deletedAt) {
    return apiError(401, "UNAUTHORIZED", "User account not found");
  }

  if (!(await verifyPassword(body.password, user.passwordHash))) {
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
