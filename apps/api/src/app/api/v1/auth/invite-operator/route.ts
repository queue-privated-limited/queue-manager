import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { InviteOperatorRequestSchema, type InviteOperatorResponse } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { inviteOperator, recordInviteRefusal, sweepLapsedInvitesAfterResponse, type InviteRefusalReason } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationOwner } from "@/lib/queue/access";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

/** At most this many refused invites per owner an hour get an audit row (QM-104). */
const REFUSALS_AUDITED_PER_HOUR = 100;
/** Invites to one address an hour from all clinics together (QM-104); each clinic has 5 of its own. */
const INVITES_PER_ADDRESS_PER_HOUR = 20;

/**
 * Invite an operator to a location the caller owns (QM-67). A new operator is emailed a link to
 * set their own password; the response never carries that link or its token.
 *
 * QM-104: every invite refused once the caller is known to be a clinic owner is audited
 * (`recordInviteRefusal`) with the reason; the answers themselves are unchanged.
 */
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

  const { locationId, name, email } = body.data;
  const prisma = getPrisma();
  sweepLapsedInvitesAfterResponse(prisma);

  // The answer never depends on the audit write. Past REFUSALS_AUDITED_PER_HOUR rows an owner's
  // further refusals are only counted in the log, so retries can't fill the audit table.
  const refused = async (organizationId: string | null, reason: InviteRefusalReason, response: Response) => {
    const auditKey = `audit:invite-refused:${auth.user.sub}`;
    if (!checkRateLimit(auditKey, REFUSALS_AUDITED_PER_HOUR, 60 * 60_000).allowed) {
      console.warn(`[invite-operator] refused invite not audited: over ${REFUSALS_AUDITED_PER_HOUR} an hour for one owner (${reason})`);
      return response;
    }
    try {
      await recordInviteRefusal(prisma, { actorId: auth.user.sub, organizationId, locationId, email, reason });
    } catch (err) {
      Sentry.captureException(err);
    }
    return response;
  };

  const access = await verifyLocationOwner(prisma, auth.user, locationId);
  if (!access.ok) {
    const reason = access.response.status === 404 ? "LOCATION_NOT_FOUND" : "FORBIDDEN";
    return refused(auth.user.organizationId ?? null, reason, access.response);
  }
  const { organizationId } = access.location;

  // Per-owner cap: invites create accounts and send email, so one owner can't do either in bulk.
  if (!checkRateLimit(`auth:invite:actor:${auth.user.sub}`, 30, 60 * 60_000).allowed) {
    return refused(organizationId, "RATE_LIMITED_OWNER", apiError(429, "RATE_LIMITED", "Too many invites. Try again in an hour."));
  }
  // Per-address cap, like forgot-password (QM-34): invites can't be used to flood one inbox.
  // Counted per inviting organization (QM-104), so one clinic can't use up another's invites to
  // the same person. Across clinics the inbox is still safe: only the clinic whose invite holds
  // the address can send it another link, until that invite lapses.
  if (!checkRateLimit(`auth:invite:address:${organizationId}:${email}`, 5, 60 * 60_000).allowed) {
    return refused(
      organizationId,
      "RATE_LIMITED_ADDRESS",
      apiError(429, "RATE_LIMITED", "Too many invites to this address. Try again in an hour."),
    );
  }
  // And an overall cap for the address across every clinic, so many clinics together can't flood
  // one inbox either (checked after the clinic's own, so a clinic over its limit doesn't use it up).
  if (!checkRateLimit(`auth:invite:address:${email}`, INVITES_PER_ADDRESS_PER_HOUR, 60 * 60_000).allowed) {
    return refused(
      organizationId,
      "RATE_LIMITED_ADDRESS_ALL_CLINICS",
      apiError(429, "RATE_LIMITED", "Too many invites to this address. Try again in an hour."),
    );
  }

  const result = await inviteOperator(prisma, {
    actorId: auth.user.sub,
    organizationId,
    locationId,
    name,
    email,
  });
  if (!result.ok) {
    return refused(organizationId, result.refusal.code, apiError(409, result.refusal.code, result.refusal.message));
  }

  const response: InviteOperatorResponse = { operator: result.operator, locationId, outcome: result.outcome };
  return NextResponse.json(response, { status: 201 });
}
