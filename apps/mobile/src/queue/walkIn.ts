import { IndianMobileSchema, PhoneSchema, type Gender, type WalkInRequest } from "@qm/shared";

export type WalkInForm = {
  patientName: string;
  phoneNumber: string;
  ageText: string;
  gender: Gender | null;
  smsConsent: boolean;
};

/**
 * Validates the desk's walk-in form and builds the request (QM-65). The same idempotency key is
 * sent on every attempt of one submission, so a retry after a timeout returns the same token.
 * The phone is optional unless the visitor wants turn alerts.
 */
export function buildWalkInRequest(
  locationId: string,
  form: WalkInForm,
  idempotencyKey: string,
  allowDuplicatePhone = false,
): { ok: true; body: WalkInRequest } | { ok: false; error: string } {
  const patientName = form.patientName.trim();
  if (!patientName) return { ok: false, error: "Enter the patient's name." };

  const ageText = form.ageText.trim();
  const age = ageText ? Number(ageText) : undefined;
  if (age !== undefined && (!Number.isInteger(age) || age < 0 || age > 130)) {
    return { ok: false, error: "Enter a valid age between 0 and 130." };
  }

  let phoneNumber: string | undefined;
  if (form.phoneNumber.trim()) {
    // Same E.164 rule as the API (QM-33), so the desk sees the clear message, not a 400.
    const phone = PhoneSchema.safeParse(form.phoneNumber);
    if (!phone.success) return { ok: false, error: phone.error.issues[0]?.message ?? "Enter a valid phone number." };
    phoneNumber = phone.data;
    // Turn alerts and the desk code go to Indian mobiles only (QM-213, QM-215).
    if (form.smsConsent && !IndianMobileSchema.safeParse(phoneNumber).success) {
      return { ok: false, error: "Turn alerts need an Indian mobile number. Change the number, or turn alerts off." };
    }
  } else if (form.smsConsent) {
    return { ok: false, error: "Add a phone number to send turn alerts, or turn alerts off." };
  }

  return {
    ok: true,
    body: {
      locationId,
      patientName,
      ...(phoneNumber ? { phoneNumber } : {}),
      ...(form.gender ? { gender: form.gender } : {}),
      ...(age !== undefined ? { age } : {}),
      smsConsent: phoneNumber ? form.smsConsent : false,
      idempotencyKey,
      ...(allowDuplicatePhone ? { allowDuplicatePhone: true } : {}),
    },
  };
}

/** A fresh key for one intake submission. */
export function createWalkInKey(): string {
  return `walkin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * The confirmation for a walk-in whose token was issued after the operator switched location
 * (QM-156). Its card belongs to the location it was issued at, so the newly selected location shows
 * this note instead, and screen readers hear the same words.
 */
export function issuedElsewhereNote(
  issued: { tokenNumber: number; patientName: string },
  locationId: string,
  locations: readonly { id: string; name: string }[],
): string {
  const where = locations.find((l) => l.id === locationId)?.name ?? "the previous location";
  return `Token ${issued.tokenNumber} issued to ${issued.patientName} at ${where}.`;
}

/**
 * How the desk confirms an issued walk-in token. At the location it was issued at, the issued-token
 * card shows it (`note` is null). After a switch, the new location shows `note` instead (QM-156).
 * Either way screen readers hear `announcement` once, and the note is that same text.
 */
export function walkInConfirmation(
  issued: { tokenNumber: number; patientName: string },
  issuedAtLocationId: string,
  stillCurrent: boolean,
  locations: readonly { id: string; name: string }[],
): { announcement: string; note: string | null } {
  if (stillCurrent) {
    return { announcement: `Token ${issued.tokenNumber} issued to ${issued.patientName}.`, note: null };
  }
  const note = issuedElsewhereNote(issued, issuedAtLocationId, locations);
  return { announcement: note, note };
}
