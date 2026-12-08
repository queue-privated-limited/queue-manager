import {
  PASSWORD_BREACHED_MESSAGE,
  PASSWORD_TOO_COMMON_MESSAGE,
  PASSWORD_TOO_SHORT_MESSAGE,
  ResetPasswordRequestSchema,
} from "@qm/shared";

export type ResetErrors = { form?: string; password?: string; confirm?: string };

/** Client checks before POST /auth/reset-password (QM-56). An empty object means valid. */
export function validateNewPassword(token: string | undefined, password: string, confirm: string): ResetErrors {
  if (!token || token.length < 16) return { form: "This reset link is incomplete. Request a new one." };
  const parsed = ResetPasswordRequestSchema.safeParse({ token, newPassword: password });
  if (!parsed.success) return { password: newPasswordMessage(parsed.error.issues) };
  if (password !== confirm) return { confirm: "The passwords don't match." };
  return {};
}

/**
 * App copy for a new password the shared rule refused (QM-100): the reason when it is too easy
 * to guess, otherwise the length rule.
 */
export function newPasswordMessage(issues: ReadonlyArray<{ message: string }>): string {
  // A short password can break both rules; the length rule is the one to fix first.
  if (issues.some((issue) => issue.message === PASSWORD_TOO_SHORT_MESSAGE)) return PASSWORD_TOO_SHORT_MESSAGE;
  return issues.some((issue) => issue.message === PASSWORD_TOO_COMMON_MESSAGE)
    ? PASSWORD_TOO_COMMON_MESSAGE
    : PASSWORD_TOO_SHORT_MESSAGE;
}

/** What the forgot-password screen says for a response. Only a 200 says a link was sent. */
export function forgotPasswordOutcome(status: number): { ok: boolean; text: string } {
  if (status === 200) {
    return { ok: true, text: "If an account exists for that email, we've sent a reset link. Check your inbox." };
  }
  if (status === 429) return { ok: false, text: "Too many requests. Wait a minute, then try again." };
  return { ok: false, text: "Couldn't request a reset link. Try again in a moment." };
}

/** expo-router gives an array when a query key repeats (?token=a&token=b). */
export function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** App copy for a failed reset. */
export function resetPasswordError(status: number, code: string | undefined, invite = false): string {
  if (code === "INVALID_RESET_TOKEN") return unusableLinkHelp(invite).text;
  if (code === "PASSWORD_BREACHED") return PASSWORD_BREACHED_MESSAGE;
  if (status === 429) return "Too many attempts. Wait a minute, then try again.";
  return "Couldn't reset your password. Try again in a moment.";
}

/**
 * Wording for the set-password screen. An invited operator (QM-67) arrives with `invite=1` and is
 * choosing a first password, not replacing one; the token and the request are the same.
 */
export function setPasswordCopy(invite: boolean): {
  title: string;
  passwordLabel: string;
  confirmLabel: string;
  done: string;
  submit: string;
  signIn: string;
} {
  if (invite) {
    return {
      title: "Set your password",
      passwordLabel: "Password",
      confirmLabel: "Confirm password",
      done: "Your password is set. Sign in with your email address to run the queue.",
      submit: "Save password",
      signIn: "Sign in",
    };
  }
  return {
    title: "Choose a new password",
    passwordLabel: "New password",
    confirmLabel: "Confirm new password",
    done: "Your password has been changed. Any other devices signed in to your account will be signed out within 15 minutes.",
    submit: "Save new password",
    signIn: "Sign in with your new password",
  };
}

/** App copy for a link that no longer works; an invitee is told who can send another. */
export function unusableLinkHelp(invite: boolean): { text: string; action: string } {
  return invite
    ? { text: "This invite link has expired or was already used. Ask the clinic to send a new one, or request a link yourself.", action: "Email me a link" }
    : { text: "This link has expired or was already used. Request a new one.", action: "Request a new link" };
}
