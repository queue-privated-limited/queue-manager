import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";
import type { PrismaClient } from "../../../generated/prisma/client";
import {
  dispatchCalledNotification,
  dispatchMissedApproachingText,
  dispatchTurnApproachingNotifications,
} from "./dispatcher";
import { thrownErrorFacts } from "./errorCodes";
import { sendReservedVerification, sweepSendLedgersThrottled } from "./phoneVerifyCaps";
import type { PhoneVerifyProvider } from "./verifyProvider";

/**
 * Sends "your turn is near" alerts once the response has gone out (QM-70), so a desk action never
 * waits on the SMS, WhatsApp and push providers. The queue change is already committed and
 * published; a failure here is reported and can't fail the request.
 */
export function notifyTurnApproachingAfterResponse(
  prisma: PrismaClient,
  locationId: string,
  queueDate: Date,
): void {
  after(async () => {
    try {
      await dispatchTurnApproachingNotifications(prisma, locationId, queueDate);
    } catch (err) {
      Sentry.captureException(err);
    }
    await sweepSendLedgersAfterResponse(prisma);
  });
}

/**
 * Sends "it's your turn" (QM-68) for the call made at `calledAt`, once the response has gone out,
 * like the alerts above. Scheduled only by the request whose claim made the call.
 */
export function notifyCalledAfterResponse(prisma: PrismaClient, queueEntryId: string, calledAt: Date): void {
  after(async () => {
    try {
      await dispatchCalledNotification(prisma, queueEntryId, calledAt);
    } catch (err) {
      Sentry.captureException(err);
    }
    await sweepSendLedgersAfterResponse(prisma);
  });
}

/** Once a desk code confirmed a walk-in (QM-215): the "turn is near" text it may have missed, then the sweep. */
export function notifyWalkInConfirmedAfterResponse(prisma: PrismaClient, queueEntryId: string): void {
  after(async () => {
    try {
      await dispatchMissedApproachingText(prisma, queueEntryId);
    } catch (err) {
      Sentry.captureException(err);
    }
    await sweepSendLedgersAfterResponse(prisma);
  });
}

/**
 * A code start's after-response step, for accounts (QM-214) and walk-ins (QM-215): asks Verify to
 * send the reserved code (null: a cap suppressed it, so there is nothing to send), then sweeps.
 */
export async function sendVerificationAfterResponse(
  prisma: PrismaClient,
  verificationId: string | null,
  provider: PhoneVerifyProvider,
): Promise<void> {
  if (verificationId) {
    try {
      await sendReservedVerification(prisma, verificationId, provider);
    } catch (err) {
      // A database error: fixed facts only, never the error's text (QM-151).
      Sentry.captureMessage("Phone verification send not recorded", {
        level: "error",
        tags: { phone_verification_id: verificationId, error_name: thrownErrorFacts(err).errorName },
        fingerprint: ["phone-verify-send-not-recorded"],
      });
    }
  }
  await sweepSendLedgersAfterResponse(prisma);
}

/**
 * The after-response sweep: QM-213's recipient hashes past their 48 hours, QM-214's phone
 * verification rows (ADR-008 decision 2) and walk-ins' names and phones past their 90 days
 * (QM-228), at most every 10 minutes per process. Run after
 * alert dispatches and after phone verification starts and checks; reported, never thrown.
 */
export async function sweepSendLedgersAfterResponse(prisma: PrismaClient): Promise<void> {
  try {
    await sweepSendLedgersThrottled(prisma);
  } catch (err) {
    Sentry.captureException(err);
  }
}
