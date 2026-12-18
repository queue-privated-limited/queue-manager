import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";
import type { PrismaClient } from "../../../generated/prisma/client";
import { dispatchCalledNotification, dispatchTurnApproachingNotifications } from "./dispatcher";
import { sweepRecipientHashesThrottled } from "./textAlertGuard";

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
    await sweepAfterDispatch(prisma);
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
    await sweepAfterDispatch(prisma);
  });
}

/** QM-213: clears recipient hashes past their 48 hours, at most every 10 minutes per process (ADR-008); reported, never thrown. */
async function sweepAfterDispatch(prisma: PrismaClient): Promise<void> {
  try {
    await sweepRecipientHashesThrottled(prisma);
  } catch (err) {
    Sentry.captureException(err);
  }
}
