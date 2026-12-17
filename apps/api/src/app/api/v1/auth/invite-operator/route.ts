import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { type InviteOperatorRequest, InviteOperatorRequestSchema, type InviteOperatorResponse } from "@qm/shared";
import type { AccessTokenPayload } from "@/lib/auth/jwt";
import { apiError } from "@/lib/http";
import { inviteOperator, recordInviteRefusal, sweepLapsedInvitesAfterResponse, type InviteRefusalReason } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationOwner } from "@/lib/queue/access";
import { checkRateLimit, refundRateLimit } from "@/lib/rate-limit";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";
import type { PrismaClient, ServiceLocation } from "../../../../../../generated/prisma/client";

/** At most this many refused invites per owner an hour get an audit row (QM-104). */
const REFUSALS_AUDITED_PER_HOUR = 100;
/** Invites to one address an hour from all clinics together (QM-104); each clinic has 5 of its own. */
const INVITES_PER_ADDRESS_PER_HOUR = 20;
/** Emailed invites a day from a clinic the founder hasn't approved (QM-81). */
const UNREVIEWED_INVITES_PER_DAY = 5;

/**
 * Invite an operator to a location the caller owns (QM-67). A new operator is emailed a link to
 * set their own password; the response never carries that link or its token.
 *
 * QM-104: every invite refused once the caller is known to be a clinic owner is audited
 * (`recordInviteRefusal`) with the reason; the answers themselves are unchanged.
 */
export const POST = defineRoute({
  roles: ["SERVICE_PROVIDER"],
  // Per IP, before sign-in.
  rateLimit: { by: "ip", prefix: "auth:invite", limit: 20, windowMs: 60_000, message: "Too many invite attempts" },
  body: InviteOperatorRequestSchema,
  access: {
    // QM-130: both refusals answer alike; only the audit row says which it was.
    notFound: "LOCATION_NOT_FOUND",
    load: async ({ user, body }) => {
      const prisma = getPrisma();
      sweepLapsedInvitesAfterResponse(prisma);
      const access = await verifyLocationOwner(prisma, user, body.locationId);
      if (access.ok) return access.location;
      await auditRefusal(prisma, user, body, user.organizationId ?? null, access.refusal);
      return null;
    },
  },
  handler: invite,
});

/**
 * Audits a refused invite. The answer never depends on the audit write. Past
 * REFUSALS_AUDITED_PER_HOUR rows an owner's further refusals are only counted in the log, so
 * retries can't fill the audit table.
 */
async function auditRefusal(
  prisma: PrismaClient,
  user: AccessTokenPayload,
  { locationId, email }: InviteOperatorRequest,
  organizationId: string | null,
  reason: InviteRefusalReason,
): Promise<void> {
  const auditKey = `audit:invite-refused:${user.sub}`;
  if (!checkRateLimit(auditKey, REFUSALS_AUDITED_PER_HOUR, 60 * 60_000).allowed) {
    console.warn(`[invite-operator] refused invite not audited: over ${REFUSALS_AUDITED_PER_HOUR} an hour for one owner (${reason})`);
    return;
  }
  try {
    await recordInviteRefusal(prisma, { actorId: user.sub, organizationId, locationId, email, reason });
  } catch (err) {
    Sentry.captureException(err);
  }
}

async function invite({ user, body, resource: location }: RouteInput<InviteOperatorRequest, ServiceLocation>) {
  const { locationId, name, email } = body;
  const prisma = getPrisma();
  const refused = async (organizationId: string, reason: InviteRefusalReason, response: Response) => {
    await auditRefusal(prisma, user, body, organizationId, reason);
    return response;
  };
  const { organizationId } = location;

  // Per-owner cap: invites create accounts and send email, so one owner can't do either in bulk.
  if (!checkRateLimit(`auth:invite:actor:${user.sub}`, 30, 60 * 60_000).allowed) {
    return refused(organizationId, "RATE_LIMITED_OWNER", apiError(429, "RATE_LIMITED", "Too many invites. Try again in an hour."));
  }
  // Per-address caps, like forgot-password (QM-34): invites can't be used to flood one inbox.
  // QM-104: 5 an hour per inviting organization, so one clinic can't use up another's invites to
  // the same person, and 20 an hour across all clinics, so many clinics together can't flood it
  // either. They guard the inbox, so they count only invites that email a link: a slot is
  // reserved before the invite (atomically, so a burst can't slip past) and given back for any
  // other outcome (refused, assigned without an email, email not sent, an error). Otherwise
  // refused attempts by anyone would use up a real clinic's invites to that address.
  const ownKey = `auth:invite:address:${organizationId}:${email}`;
  if (!checkRateLimit(ownKey, 5, 60 * 60_000).allowed) {
    return refused(
      organizationId,
      "RATE_LIMITED_ADDRESS",
      apiError(429, "RATE_LIMITED", "Too many invites to this address. Try again in an hour."),
    );
  }
  const sharedKey = `auth:invite:address:${email}`;
  if (!checkRateLimit(sharedKey, INVITES_PER_ADDRESS_PER_HOUR, 60 * 60_000).allowed) {
    refundRateLimit(ownKey);
    return refused(
      organizationId,
      "RATE_LIMITED_ADDRESS_ALL_CLINICS",
      apiError(429, "RATE_LIMITED", "Too many invites to this address. Try again in an hour."),
    );
  }
  // QM-81: a clinic the founder hasn't approved can email UNREVIEWED_INVITES_PER_DAY invites a day,
  // so an unvetted sign-up can't send invites in bulk. Counted like the caps above, and like them
  // kept in memory per instance (accepted risk, ADR-007; QM-72 moves them).
  const review = await prisma.organization.findUnique({ where: { id: organizationId }, select: { reviewStatus: true } });
  const unreviewedKey = review?.reviewStatus === "APPROVED" ? null : `auth:invite:unreviewed-clinic:${organizationId}`;
  if (unreviewedKey && !checkRateLimit(unreviewedKey, UNREVIEWED_INVITES_PER_DAY, 24 * 60 * 60_000).allowed) {
    refundRateLimit(ownKey);
    refundRateLimit(sharedKey);
    return refused(
      organizationId,
      "RATE_LIMITED_UNREVIEWED_CLINIC",
      apiError(
        429,
        "RATE_LIMITED",
        `While your clinic is under review you can invite ${UNREVIEWED_INVITES_PER_DAY} people a day. Try again tomorrow.`,
      ),
    );
  }

  let emailed = false;
  try {
    const result = await inviteOperator(prisma, {
      actorId: user.sub,
      organizationId,
      locationId,
      name,
      email,
    });
    if (!result.ok) {
      return refused(organizationId, result.refusal.code, apiError(409, result.refusal.code, result.refusal.message));
    }
    emailed = result.outcome === "INVITE_SENT";

    const response: InviteOperatorResponse = { operator: result.operator, locationId, outcome: result.outcome };
    return NextResponse.json(response, { status: 201 });
  } finally {
    if (!emailed) {
      refundRateLimit(ownKey);
      refundRateLimit(sharedKey);
      if (unreviewedKey) refundRateLimit(unreviewedKey);
    }
  }
}
