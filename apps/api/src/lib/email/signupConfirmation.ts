import { escapeHtml, webAppBase } from "./passwordReset";
import type { EmailMessage } from "./resend";

/** How long a sign-up confirmation link works (QM-112); the sign-up lapses with it. */
export const SIGNUP_LINK_HOURS = 24;
export const SIGNUP_LINK_TTL_MS = SIGNUP_LINK_HOURS * 60 * 60 * 1000;

/** The web app's confirmation screen, which reads the one-time token from the link. */
export function signupConfirmationLink(token: string): string | null {
  const base = webAppBase();
  return base ? `${base}/verify-email?token=${encodeURIComponent(token)}` : null;
}

/**
 * The email that confirms a sign-up (QM-112), or null when the link can't be built. Like the
 * reset email it carries no text typed by a user (not even the name given at sign-up): anyone
 * can sign up with any address, so this email goes to whoever owns the address someone typed.
 */
export function buildSignupConfirmationEmail({ to, token }: { to: string; token: string }): EmailMessage | null {
  const link = signupConfirmationLink(token);
  if (!link) return null;
  const subject = "Confirm your email for Queue Manager";
  const intro =
    "Someone used this email address to create a Queue Manager account. If it was you, confirm the address with this link, then sign in:";
  const outro = `The link works once and expires in ${SIGNUP_LINK_HOURS} hours. If you didn't create an account, ignore this email: no account is created and nothing else happens.`;
  const text = ["Hi,", "", intro, link, "", outro, "", "Queue Manager"].join("\n");
  const safeLink = escapeHtml(link);
  const html = [
    "<p>Hi,</p>",
    `<p>${escapeHtml(intro)}</p>`,
    `<p><a href="${safeLink}">Confirm my email</a></p>`,
    `<p>Or copy this address into your browser: ${safeLink}</p>`,
    `<p>${escapeHtml(outro)}</p>`,
    "<p>Queue Manager</p>",
  ].join("\n");
  return { to, subject, text, html };
}
