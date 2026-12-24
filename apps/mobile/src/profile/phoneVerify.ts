import type { ApiRefusal } from "../api/qmApi";

/**
 * What Profile's phone verify flow says (QM-214, ADR-008 decision 10). Plain module (no React
 * Native imports) so it can be unit-tested.
 */

type Refusal = Pick<ApiRefusal, "status" | "code" | "message" | "details">;

const UNAVAILABLE = "Phone verification isn't available right now. Try again later.";

/** "40 seconds", "2 minutes" or "3 hours" from a 429's `details.retryAfterSeconds`, rounded up. */
export function retryAfterText(details: unknown): string {
  const seconds =
    typeof details === "object" && details !== null ? (details as { retryAfterSeconds?: unknown }).retryAfterSeconds : undefined;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "a while";
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (seconds < 60) return plural(Math.ceil(seconds), "second");
  const minutes = Math.ceil(seconds / 60);
  if (minutes <= 60) return plural(minutes, "minute");
  return plural(Math.ceil(seconds / 3600), "hour");
}

/** Why a code couldn't be sent. */
export function startFailure(refusal: Refusal): string {
  if (refusal.status === 429) return `You've asked for a code recently. Try again in ${retryAfterText(refusal.details)}.`;
  if (refusal.code === "PHONE_VERIFICATION_UNAVAILABLE") return UNAVAILABLE;
  if (refusal.code === "VALIDATION_ERROR") return "Enter an Indian mobile number.";
  return "Couldn't send a code. Try again.";
}

/** Why a code wasn't accepted. */
export function checkFailure(refusal: Refusal): string {
  if (refusal.code === "PHONE_CODE_INCORRECT") return "That code isn't right. Check it and try again.";
  if (refusal.code === "PHONE_CODE_EXPIRED") return "That code has expired or can't be used any more. Ask for a new code.";
  if (refusal.status === 429) return `Too many tries. Try again in ${retryAfterText(refusal.details)}.`;
  if (refusal.code === "PHONE_VERIFICATION_UNAVAILABLE") return UNAVAILABLE;
  return "Couldn't check the code. Try again.";
}

/** The resend button, counting down the cooldown. */
export function resendLabel(secondsLeft: number): string {
  return secondsLeft > 0 ? `Resend code in ${secondsLeft} s` : "Resend code";
}

/** The number step's button: after "Change number" inside the cooldown, it waits too. */
export function sendLabel(secondsLeft: number): string {
  return secondsLeft > 0 ? `Send code in ${secondsLeft} s` : "Send code";
}

/** The saved phone's verification, under the field; null when the API doesn't say (an older one). */
export function verifyStatusText(profile: { phone: string | null; phoneVerified?: boolean }): string | null {
  if (profile.phoneVerified === undefined) return null;
  if (!profile.phone) return "Add and verify your phone to get text alerts.";
  return profile.phoneVerified ? "Verified. Text alerts go to this number." : "Not verified yet. Verify it to get text alerts.";
}
