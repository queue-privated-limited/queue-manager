import { NextResponse } from "next/server";
import { InviteOperatorRequestSchema, type InviteOperatorResponse } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { inviteOperator } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationOwner } from "@/lib/queue/access";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

/**
 * Invite an operator to a location the caller owns (QM-67). A new operator is emailed a link to
 * set their own password; the response never carries that link or its token.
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

  const access = await verifyLocationOwner(prisma, auth.user, locationId);
  if (!access.ok) return access.response;

  // Per-owner cap: invites create accounts and send email, so one owner can't do either in bulk.
  if (!checkRateLimit(`auth:invite:actor:${auth.user.sub}`, 30, 60 * 60_000).allowed) {
    return apiError(429, "RATE_LIMITED", "Too many invites. Try again in an hour.");
  }
  // Per-address cap, like forgot-password (QM-34): invites can't be used to flood one inbox.
  if (!checkRateLimit(`auth:invite:address:${email}`, 5, 60 * 60_000).allowed) {
    return apiError(429, "RATE_LIMITED", "Too many invites to this address. Try again in an hour.");
  }

  const result = await inviteOperator(prisma, {
    actorId: auth.user.sub,
    organizationId: access.location.organizationId,
    locationId,
    name,
    email,
  });
  if (!result.ok) return apiError(409, result.refusal.code, result.refusal.message);

  const response: InviteOperatorResponse = { operator: result.operator, locationId, outcome: result.outcome };
  return NextResponse.json(response, { status: 201 });
}
