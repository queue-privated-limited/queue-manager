import { escapeHtml, passwordResetLink } from "./passwordReset";
import type { EmailMessage } from "./resend";

/** How long an operator's set-password link works (QM-67). */
export const INVITE_LINK_HOURS = 72;
export const INVITE_TTL_MS = INVITE_LINK_HOURS * 60 * 60 * 1000;

/**
 * The email that lets an invited operator set their own password (QM-67), or null when the link
 * can't be built. Like the reset email it carries no text typed by a user: a provider chooses the
 * address and names their own clinic, so naming the clinic here would let anyone send their own
 * words to any inbox from our domain.
 */
export function buildOperatorInviteEmail({ to, token }: { to: string; token: string }): EmailMessage | null {
  const link = passwordResetLink(token, { invite: true });
  if (!link) return null;
  const subject = "You've been invited to run a queue on Queue Manager";
  const intro =
    "A clinic has added this email address as front-desk staff on Queue Manager, so you can run its queue. To finish setting up your account, choose a password with this link:";
  const outro = `The link works once and expires in ${INVITE_LINK_HOURS} hours. After that, ask the clinic to send a new one. If you weren't expecting this, ignore this email; nothing happens until a password is set.`;
  const text = ["Hi,", "", intro, link, "", outro, "", "Queue Manager"].join("\n");
  const safeLink = escapeHtml(link);
  const html = [
    "<p>Hi,</p>",
    `<p>${escapeHtml(intro)}</p>`,
    `<p><a href="${safeLink}">Set your password</a></p>`,
    `<p>Or copy this address into your browser: ${safeLink}</p>`,
    `<p>${escapeHtml(outro)}</p>`,
    "<p>Queue Manager</p>",
  ].join("\n");
  return { to, subject, text, html };
}
