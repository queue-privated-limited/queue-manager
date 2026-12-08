import { createHmac } from "node:crypto";
import { getJwtAccessSecret } from "../auth/jwt";

/**
 * Audit rows for operator invites that were refused (QM-104). They record who tried, for which
 * organization and location, and why, so a clinic owner probing or flooding addresses leaves a
 * trail. The invited address itself is not stored: the row's entity is a keyed hash of it
 * (`inviteAddressHash`). Someone holding the server's secret can check whether a given address
 * was targeted; nobody can read an address back out of the table. When the account that owns the
 * address is deleted, the hash is erased from these rows (`deleteAccountData`), as the email is
 * from the invite's own row.
 */
export const INVITE_REFUSED_ACTION = "OPERATOR_INVITE_REFUSED";
export const INVITE_ADDRESS_ENTITY = "InviteAddress";
/** What a refused invite's entity becomes once the address's account is deleted. */
export const ERASED_ADDRESS = "erased";

/**
 * HMAC-SHA-256 of the address as invites store it (trimmed, lower case), in hex. The key is
 * derived from JWT_SECRET for this one purpose. Rotating that secret makes earlier rows
 * unmatchable, which only makes them more anonymous.
 */
export function inviteAddressHash(email: string): string {
  const key = createHmac("sha256", getJwtAccessSecret()).update("qm:audit:invite-address:v1").digest();
  return createHmac("sha256", key).update(email.trim().toLowerCase()).digest("hex");
}
