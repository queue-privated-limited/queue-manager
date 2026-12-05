import { ResetPasswordRequestSchema } from "@qm/shared";

export type ResetErrors = { form?: string; password?: string; confirm?: string };

/** Client checks before POST /auth/reset-password (QM-56). An empty object means valid. */
export function validateNewPassword(token: string | undefined, password: string, confirm: string): ResetErrors {
  if (!token || token.length < 16) return { form: "This reset link is incomplete. Request a new one." };
  const parsed = ResetPasswordRequestSchema.safeParse({ token, newPassword: password });
  if (!parsed.success) return { password: "Use at least 8 characters." };
  if (password !== confirm) return { confirm: "The passwords don't match." };
  return {};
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
export function resetPasswordError(status: number, code: string | undefined): string {
  if (code === "INVALID_RESET_TOKEN") {
    return "This link has expired or was already used. Request a new one.";
  }
  if (status === 429) return "Too many attempts. Wait a minute, then try again.";
  return "Couldn't reset your password. Try again in a moment.";
}
