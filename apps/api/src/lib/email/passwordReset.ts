import type { EmailMessage } from "./resend";

/** Must match RESET_TTL_MS in the forgot-password route. */
export const RESET_LINK_MINUTES = 15;

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * The web app's address for emailed links, or null when WEB_APP_URL isn't set: no fallback, so a
 * link never points at the wrong app.
 */
export function webAppBase(): string | null {
  return process.env.WEB_APP_URL?.trim().replace(/\/+$/, "") || null;
}

/** The web app's reset screen, which reads the one-time token from the link (QM-56). */
export function passwordResetLink(token: string, { invite = false }: { invite?: boolean } = {}): string | null {
  const base = webAppBase();
  if (!base) return null;
  // `invite=1` only changes the screen's wording (QM-67): the token works the same way.
  return `${base}/reset-password?token=${encodeURIComponent(token)}${invite ? "&invite=1" : ""}`;
}

/**
 * The reset email, or null when the link can't be built. It carries no user-supplied text
 * (not even the account name): accounts aren't email-verified, so anyone can register
 * someone else's address and trigger this email.
 */
export function buildPasswordResetEmail({ to, token }: { to: string; token: string }): EmailMessage | null {
  const link = passwordResetLink(token);
  if (!link) return null;
  const subject = "Reset your Queue Manager password";
  const text = [
    "Hi,",
    "",
    "Someone asked to reset the password for the Queue Manager account that uses this email address. To choose a new password, open this link:",
    link,
    "",
    `The link works once and expires in ${RESET_LINK_MINUTES} minutes. If you didn't ask for this, ignore this email; your password stays the same.`,
    "",
    "Queue Manager",
  ].join("\n");
  const safeLink = escapeHtml(link);
  const html = [
    "<p>Hi,</p>",
    "<p>Someone asked to reset the password for the Queue Manager account that uses this email address. To choose a new password, open this link:</p>",
    `<p><a href="${safeLink}">Choose a new password</a></p>`,
    `<p>Or copy this address into your browser: ${safeLink}</p>`,
    `<p>The link works once and expires in ${RESET_LINK_MINUTES} minutes. If you didn't ask for this, ignore this email; your password stays the same.</p>`,
    "<p>Queue Manager</p>",
  ].join("\n");
  return { to, subject, text, html };
}
