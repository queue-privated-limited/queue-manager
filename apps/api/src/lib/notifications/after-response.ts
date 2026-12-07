import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";
import type { PrismaClient } from "../../../generated/prisma/client";
import { dispatchTurnApproachingNotifications } from "./dispatcher";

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
  });
}
