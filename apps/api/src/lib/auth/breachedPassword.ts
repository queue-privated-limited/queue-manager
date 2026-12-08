import { createHash } from "node:crypto";

export { PASSWORD_BREACHED_MESSAGE } from "@qm/shared";

/**
 * Has this password appeared in a known data breach (QM-100)? Asks Have I Been Pwned's Pwned
 * Passwords range API with k-anonymity: only the first 5 hex characters of the password's SHA-1
 * leave the server, and the match is made here against the returned suffixes. `Add-Padding`
 * makes every response a similar size, so its length says nothing about the prefix.
 *
 * Fails open: if the service is slow (over PWNED_TIMEOUT_MS) or unreachable, the answer is
 * "not known to be breached" and sign-up goes on. The shared rule (`isTooCommonPassword`) has
 * already refused the most guessable passwords by then.
 */
export const PWNED_RANGE_URL = "https://api.pwnedpasswords.com/range/";
export const PWNED_TIMEOUT_MS = 2_000;

export async function isBreachedPassword(
  password: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const sha1 = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  try {
    const res = await fetchImpl(`${PWNED_RANGE_URL}${prefix}`, {
      headers: { "Add-Padding": "true", "User-Agent": "queue-manager-api" },
      signal: AbortSignal.timeout(PWNED_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`[password] Pwned Passwords answered ${res.status}; skipping the breach check`);
      return false;
    }
    const body = await res.text();
    for (const line of body.split("\n")) {
      const [hashSuffix, count] = line.trim().split(":");
      // Padding lines have a count of 0 and are not real breaches.
      if (hashSuffix === suffix && Number(count) > 0) return true;
    }
    return false;
  } catch (error) {
    const reason = error instanceof Error ? error.name : "unknown error";
    console.warn(`[password] Pwned Passwords unreachable (${reason}); skipping the breach check`);
    return false;
  }
}
