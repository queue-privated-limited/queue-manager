import { NextResponse } from "next/server";
import {
  type AlertsAvailability,
  type DeleteAccountRequest,
  DeleteAccountRequestSchema,
  type UpdateProfileRequest,
  UpdateProfileRequestSchema,
} from "@qm/shared";
import { deleteAccountData } from "@/lib/account/deleteAccount";
import { lockUserRow } from "@/lib/account/lockUser";
import { verifyPassword } from "@/lib/auth/password";
import { PROFILE_SELECT, toProfile } from "@/lib/auth/profile";
import { notifyTurnApproachingAfterResponse } from "@/lib/notifications/after-response";
import { closeOpenPhoneVerifications } from "@/lib/notifications/phoneVerifyCaps";
import { isSmsConfigured } from "@/lib/notifications/smsConfigured";
import { isPhoneVerificationConfigured } from "@/lib/notifications/verifyProvider";
import { walkInAlertsAvailable } from "@/lib/notifications/walkInAlerts";
import { textAlertChannel } from "@/lib/notifications/textAlertGuard";
import { publishQueueUpdate } from "@/lib/queue/events";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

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
  // the one channel the dispatcher sends them on, so its copy promises only that channel. QM-214:
  // and offers the phone verify flow only when verification can run. QM-215: the desk asks a walk-in
  // for consent only when both can.
  const alerts: AlertsAvailability = {
    sms: isSmsConfigured(),
    channel: textAlertChannel(),
    phoneVerification: isPhoneVerificationConfigured(),
    walkIn: walkInAlertsAvailable(),
  };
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
    // The account's row first, as the verify routes take it (ADR-008 decision 5), so a check can't
    // bind a code between this read and the write.
    await lockUserRow(tx, caller.sub);
    const current = await tx.user.findUniqueOrThrow({ where: { id: caller.sub }, select: { phone: true } });
    // QM-214: a different phone is unverified (the database's trigger clears phoneVerifiedAt too),
    // and a code already sent for the account can't verify anything any more. Saving the same phone
    // keeps its verification.
    const changed = current.phone !== body.phone;
    if (changed) await closeOpenPhoneVerifications(tx, caller.sub);
    const user = await tx.user.update({
      where: { id: caller.sub },
      data: changed ? { phone: body.phone, phoneVerifiedAt: null } : { phone: body.phone },
      select: PROFILE_SELECT,
    });
    // Never log the phone itself (PII); the audit trail records that it changed.
    await tx.auditLog.create({
      data: {
        actorId: caller.sub,
        action: "PROFILE_PHONE_UPDATED",
        entityType: "User",
        entityId: caller.sub,
        ...(changed ? { metadata: { verificationCleared: true } } : {}),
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
