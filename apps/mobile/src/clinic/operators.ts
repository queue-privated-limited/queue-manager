import { InviteOperatorRequestSchema, type InviteOperatorRequest, type InviteOutcome, type OperatorDto } from "@qm/shared";
import { fieldErrors } from "../ui/fieldErrors";

export type InviteForm = { name: string; email: string };

export type InviteField = "name" | "email";

export const emptyInviteForm: InviteForm = { name: "", email: "" };

/** Plain-language messages for the API's own rules (the shared schema), one per field. */
const FIELD_MESSAGES: Record<InviteField, string> = {
  name: "Enter their name, at least 2 characters.",
  email: "Enter a valid email address, such as desk@clinic.com.",
};

/** Validates the invite form with the same schema as the API (QM-67) and builds the request. */
export function buildInviteRequest(
  locationId: string,
  form: InviteForm,
): { ok: true; body: InviteOperatorRequest } | { ok: false; errors: Partial<Record<InviteField | "_form", string>> } {
  const parsed = InviteOperatorRequestSchema.safeParse({ locationId, ...form });
  if (!parsed.success) {
    const errors: Partial<Record<InviteField | "_form", string>> = {};
    for (const [field, message] of Object.entries(fieldErrors(parsed.error.issues))) {
      if (field in FIELD_MESSAGES) errors[field as InviteField] = FIELD_MESSAGES[field as InviteField];
      else errors._form = message;
    }
    return { ok: false, errors };
  }
  return { ok: true, body: parsed.data };
}

/** The line under an operator who has not set a password yet; null once they have. */
export function operatorStatusText(status: OperatorDto["status"]): string | null {
  if (status === "INVITE_PENDING") return "Invite pending. They have not set a password yet.";
  if (status === "INVITE_EXPIRED") return "No working invite link. Send a new one.";
  return null;
}

/** Whether a new set-password link can be sent: only while no password has been set. */
export function canResendInvite(status: OperatorDto["status"]): boolean {
  return status !== "ACTIVE";
}

/** What to tell the owner after an invite, by what the API did. */
export function inviteOutcomeMessage(outcome: InviteOutcome, operator: Pick<OperatorDto, "name" | "email">): string {
  if (outcome === "INVITE_SENT") {
    return `Invite sent to ${operator.email}. The link to set a password works once and expires in 72 hours. If it is not used by then, the invite is cancelled.`;
  }
  if (outcome === "INVITE_NOT_SENT") {
    return `${operator.name} was added, but the email to ${operator.email} could not be sent. Use Send new link to try again.`;
  }
  return `${operator.name} already has an account and can now run this queue.`;
}

/** The list after an invite: the operator added, or replaced if already listed, sorted by name. */
export function withOperator(list: OperatorDto[], operator: OperatorDto): OperatorDto[] {
  return [...list.filter((o) => o.id !== operator.id), operator].sort((a, b) => a.name.localeCompare(b.name));
}
