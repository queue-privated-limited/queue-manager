import { NextResponse } from "next/server";
import { ForgotPasswordRequestSchema } from "@qm/shared";
import { lockUserRow } from "@/lib/account/lockUser";
import { issuePasswordToken } from "@/lib/auth/passwordToken";
import { buildPasswordResetEmail, RESET_LINK_MINUTES } from "@/lib/email/passwordReset";
import { sendEmail } from "@/lib/email/resend";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const RESET_TTL_MS = RESET_LINK_MINUTES * 60 * 1000;

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`auth:forgot:${ip}`, 10, 60_000);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many password reset requests");
  }

  const body = await parseJsonBody(request, ForgotPasswordRequestSchema);
  if (!body.ok) return body.response;

  // Per-account cap (QM-34): stops reset-email/SMS pumping at one address from many IPs.
  // Over the cap we silently skip sending and still return the generic 200, so an attacker
  // can't block the owner's recovery or learn that a limit was hit; earlier links stay valid.
  const withinAccountCap = checkRateLimit(`auth:forgot:account:${body.data.email}`, 5, 60 * 60_000).allowed;

  const prisma = getPrisma();
  const user = withinAccountCap
    ? await prisma.user.findUnique({ where: { email: body.data.email } })
    : null;

  // Under the account's row lock, like every other change to its links (QM-67): an unused invite
  // account can be deleted at any moment, and that must not turn this answer into an error.
  // QM-104: an invite nobody has accepted yet gets no link here. Anyone can call this endpoint,
  // and a working link keeps an invite from lapsing, so a link from here would let anyone hold the
  // address for ever. The invitee asks the clinic to invite them again instead. The answer is the
  // same generic 200, so nothing about the account shows.
  const rawToken =
    user && !user.deletedAt
      ? await prisma.$transaction(async (tx) => {
          await lockUserRow(tx, user.id);
          const current = await tx.user.findUnique({ where: { id: user.id }, select: { id: true, pendingInviteAt: true } });
          return current && current.pendingInviteAt === null ? issuePasswordToken(tx, user.id, RESET_TTL_MS) : null;
        })
      : null;

  if (user && rawToken) {
    // QM-56: email the one-time link. Not awaited, so the slow part (the call to Resend) doesn't
    // make a real account answer noticeably slower than an unknown one. Never return or log rawToken.
    const email = buildPasswordResetEmail({ to: user.email, token: rawToken });
    if (!email) {
      console.warn("[forgot-password] reset email not sent: EMAIL_NOT_CONFIGURED (WEB_APP_URL)");
    } else {
      void sendEmail(email).then((result) => {
        if (!result.ok) console.warn(`[forgot-password] reset email not sent: ${result.error}`);
      });
    }
  }

  // Always return 200 to prevent account enumeration
  return NextResponse.json(
    {
      message:
        "If an account exists for that email, a password reset link has been sent.",
    },
    { status: 200 },
  );
}
