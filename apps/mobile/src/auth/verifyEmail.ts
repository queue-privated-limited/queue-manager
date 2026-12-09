/**
 * QM-112: sign-up confirms the address before the account exists. Copy and decisions for the
 * "check your email" state (after sign-up, or a sign-in refused with EMAIL_NOT_VERIFIED) and for
 * the /verify-email screen the emailed link opens.
 */

/** The sign-in refusal that means "this sign-up is waiting for its confirmation link". */
export const EMAIL_NOT_VERIFIED = "EMAIL_NOT_VERIFIED";

/** What the sign-in screen says for a failed request. */
export function loginErrorMessage(status: number): string {
  if (status === 429) return "Too many attempts. Wait a few minutes, then try again.";
  if (status === 401) return "That email and password don't match. Check them and try again.";
  return "Couldn't sign in because of a problem on our side. Try again in a minute.";
}

/** The "check your email" state's text; `fromSignIn` when a sign-in was refused, not a fresh sign-up. */
export function checkEmailCopy(email: string, fromSignIn: boolean): { title: string; body: string; hint: string } {
  return {
    title: "Check your email",
    body: fromSignIn
      ? `Confirm your email address before you sign in. We sent a link to ${email} when you signed up.`
      : `We've sent a link to ${email}. Open it and enter the password you just chose to create your account, then sign in.`,
    hint: "The link works once, within 24 hours of signing up. If it hasn't arrived after a few minutes, check your spam folder or send a new one.",
  };
}

/** What the resend button says happened. Only a 200 says a link may be on its way. */
export function resendOutcome(status: number): { ok: boolean; text: string } {
  if (status === 200) {
    return { ok: true, text: "We've sent a new link if your sign-up is still waiting. Earlier links no longer work." };
  }
  if (status === 429) return { ok: false, text: "Too many requests. Wait a minute, then try again." };
  return { ok: false, text: "Couldn't send a new link. Try again in a moment." };
}

export type VerifyOutcome = {
  ok: boolean;
  text: string;
  /** The next step the screen offers. */
  action: { label: string; href: "/login" | "/register" | "/forgot-password" } | null;
  /** True when trying the same link again could work (a network or server problem). */
  retry: boolean;
};

/** What the /verify-email screen says for a response from POST /auth/verify-email. */
export function verifyEmailOutcome(status: number, code: string | undefined): VerifyOutcome {
  const signIn = { label: "Sign in", href: "/login" } as const;
  const signUp = { label: "Create your account again", href: "/register" } as const;
  if (status === 200) {
    return { ok: true, text: "Your email is confirmed and your account is ready. Sign in to continue.", action: signIn, retry: false };
  }
  switch (code) {
    case "VERIFICATION_LINK_USED":
      return { ok: false, text: "This link has already been used, so your email is confirmed. Sign in to continue.", action: signIn, retry: false };
    case "VERIFICATION_LINK_EXPIRED":
      return {
        ok: false,
        text: "This link has expired, and the sign-up with it. Create your account again to get a new link.",
        action: signUp,
        retry: false,
      };
    case "VERIFICATION_PASSWORD_MISMATCH":
      return {
        ok: false,
        text: "That isn't the password you chose when you signed up. Check it and try again.",
        action: null,
        retry: true,
      };
    case "VERIFICATION_LINK_INVALID":
      return {
        ok: false,
        text: "This link doesn't work. If you asked for a new link, use the one in the latest email. Otherwise, sign in to get a new link, or create your account again.",
        action: signIn,
        retry: false,
      };
    case "EMAIL_EXISTS":
      return {
        ok: false,
        text: "This email address already has an account. Sign in, or reset your password if you've forgotten it.",
        action: { label: "Reset your password", href: "/forgot-password" },
        retry: false,
      };
  }
  if (status === 429) return { ok: false, text: "Too many attempts. Wait 15 minutes, then try again.", action: null, retry: true };
  return { ok: false, text: "Couldn't confirm your email because of a problem on our side. Try again in a moment.", action: null, retry: true };
}

/** True when the link's token can't be one the API issued (missing or cut short in the email client). */
/** Client check before POST /auth/verify-email; null when the password can be sent. */
export function confirmPasswordError(password: string): string | null {
  return password.length === 0 ? "Enter the password you chose when you signed up." : null;
}

export function isIncompleteToken(token: string | undefined): boolean {
  return !token || token.length < 16;
}
