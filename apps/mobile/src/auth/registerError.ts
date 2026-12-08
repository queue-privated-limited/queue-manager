import { PASSWORD_BREACHED_MESSAGE } from "@qm/shared";

/**
 * The message the sign-up screen shows for a failed request (QM-76). Before this, every failure
 * said the email might already be registered, even a server error or a rejected field.
 */
export function registerErrorMessage(status: number, code: string | undefined): string {
  if (status === 429) {
    // Includes the per-network cap on "email exists" answers, which many visitors can share on a
    // mobile carrier's IP, so point people who already have an account to the way back in.
    return "Too many sign-up attempts from this network. If you already have an account, sign in or reset your password. Otherwise, try again later.";
  }
  if (status === 400 && code === "PASSWORD_BREACHED") return PASSWORD_BREACHED_MESSAGE;
  if (status === 409 && code === "EMAIL_EXISTS") {
    return "An account with this email already exists. Sign in, or reset your password if you've forgotten it.";
  }
  if (status === 400) {
    return "Some details weren't accepted. Check the form and try again.";
  }
  return "Couldn't create the account because of a problem on our side. Try again in a minute.";
}

/** The error code from an API error body, or undefined when the body isn't one (e.g. a proxy's HTML page). */
export async function readApiErrorCode(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { error?: { code?: unknown } };
    return typeof body?.error?.code === "string" ? body.error.code : undefined;
  } catch {
    return undefined;
  }
}
