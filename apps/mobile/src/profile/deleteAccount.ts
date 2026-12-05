import type { ProfileDto } from "@qm/shared";
import { PRIVACY_CONTACT_EMAIL } from "../legal/privacyPolicy";

/**
 * Visitors and front-desk staff can delete their own account (QM-50). Clinic owners email
 * us, because deleting an owner would orphan their clinic, its locations and staff.
 */
export function canSelfDelete(role: ProfileDto["role"]): boolean {
  return role !== "SERVICE_PROVIDER";
}

/** App copy for a failed DELETE /auth/me. */
export function deleteAccountError(status: number, code: string | undefined): string {
  if (code === "PASSWORD_INCORRECT") return "That password isn't right. Check it and try again.";
  if (code === "OWNER_DELETION_BY_EMAIL") {
    return `Clinic owner accounts are deleted by request. Email ${PRIVACY_CONTACT_EMAIL}.`;
  }
  if (status === 429) return "Too many attempts. Wait 15 minutes, then try again.";
  if (status === 401) return "Your session has ended. Sign in again, then delete your account.";
  return "Couldn't delete your account. Try again in a moment.";
}
