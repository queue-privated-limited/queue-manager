import { NextResponse } from "next/server";
import { RegisterRequestSchema, type RegisterRequest } from "@qm/shared";
import { issueAuthSession } from "@/lib/auth/session";
import { knownPassword } from "@/lib/auth/accountPassword";
import { hashPassword } from "@/lib/auth/password";
import { PASSWORD_BREACHED_MESSAGE, isBreachedPassword } from "@/lib/auth/breachedPassword";
import { apiError, parseJsonBody } from "@/lib/http";
import { cancelInviteForRegistration, isLapsedInvite, sweepLapsedInvitesAfterResponse } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { isUniqueConstraintError } from "@/lib/prismaErrors";
import { checkRateLimit, getClientIp, refundRateLimit } from "@/lib/rate-limit";

/**
 * QM-76: sign-up answers 409 for an email that already has an account, which tells the caller the
 * account exists. Sign-up signs the new account in straight away, so that answer stays; instead one
 * IP gets at most this many of them an hour. Past the cap every sign-up from that IP gets 429, so
 * the 429 says nothing about the address tried. Sign-ups of new emails don't count.
 * The cap is generous because Indian mobile carriers put many phones behind one shared IP, and a
 * visitor who forgot their account should not lock out the others. It slows bulk probing; it can't
 * stop a prober who rotates IPs. Like every limit here it lives in memory, so a restart resets it.
 */
const EMAIL_EXISTS_ANSWERS_PER_HOUR = 20;

function slugifyOrg(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${base || "org"}-${suffix}`;
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`auth:register:${ip}`, 10, 60_000);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many registration attempts");
  }

  const body = await parseJsonBody(request, RegisterRequestSchema);
  if (!body.ok) return body.response;

  // QM-100: before the email lookup, so this answer says nothing about whether the email exists.
  if (await isBreachedPassword(body.data.password)) {
    return apiError(400, "PASSWORD_BREACHED", PASSWORD_BREACHED_MESSAGE);
  }

  // Reserve a slot before the lookup (atomically, so a concurrent burst can't all slip under the
  // cap) and give it back unless this request ends up answering "email exists".
  const existsKey = `auth:register:exists:${ip}`;
  if (!checkRateLimit(existsKey, EMAIL_EXISTS_ANSWERS_PER_HOUR, 60 * 60_000).allowed) {
    // Logged so the cap's effect on real visitors (shared carrier IPs) can be watched after release.
    console.warn("[register] email-exists cap reached for a client IP; answering 429");
    return apiError(429, "RATE_LIMITED", "Too many registration attempts");
  }
  let answeredEmailExists = false;
  try {
    const response = await register(body.data);
    answeredEmailExists = response.status === 409;
    return response;
  } finally {
    if (!answeredEmailExists) refundRateLimit(existsKey);
  }
}

async function register(data: RegisterRequest): Promise<Response> {
  const { name, email, password, dob, phone, role, organizationName, category } = data;
  const prisma = getPrisma();

  sweepLapsedInvitesAfterResponse(prisma);

  // QM-104: an address whose only account is a lapsed operator invite is not taken. Signing up
  // cancels that invite (below, decided again under the account's row lock). A live invite
  // answers 409 like any account: sign-up doesn't verify the email, so it must not be able to
  // cancel a clinic's invite that may still be accepted.
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && !(await isLapsedInvite(prisma, existing, new Date()))) {
    return apiError(409, "EMAIL_EXISTS", "An account with this email already exists");
  }

  const passwordHash = await hashPassword(password);

  try {
    const created = await prisma.$transaction(async (tx) => {
      // No longer a lapsed invite (a password was set or a new invite sent): it stays untouched.
      if (existing && !(await cancelInviteForRegistration(tx, existing.id, new Date()))) return null;

      const user = await tx.user.create({
        data: {
          name,
          email,
          ...knownPassword(passwordHash),
          dob: dob ? new Date(dob) : null,
          phone: phone ?? null,
          role,
        },
      });

      let organizationId: string | null = null;
      if (role === "SERVICE_PROVIDER" && organizationName) {
        const org = await tx.organization.create({
          data: {
            name: organizationName,
            slug: slugifyOrg(organizationName),
          },
        });
        await tx.serviceProviderProfile.create({
          data: {
            userId: user.id,
            organizationId: org.id,
            category: category ?? "General",
          },
        });
        organizationId = org.id;
      }

      return { user, organizationId };
    });
    if (!created) {
      return apiError(409, "EMAIL_EXISTS", "An account with this email already exists");
    }

    const session = await issueAuthSession(prisma, {
      id: created.user.id,
      name: created.user.name,
      email: created.user.email,
      role: created.user.role,
      organizationId: created.organizationId,
    });

    return NextResponse.json(session, { status: 201 });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return apiError(
        409,
        "EMAIL_EXISTS",
        "An account with this email already exists",
      );
    }
    throw err;
  }
}
