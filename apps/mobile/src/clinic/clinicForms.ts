import {
  CreateLocationRequestSchema,
  UpdateLocationRequestSchema,
  type ServiceLocationDto,
  type UpdateLocationRequest,
} from "@qm/shared";
import { fieldErrors } from "../ui/fieldErrors";
import { visitorAccess, type ReviewStatus } from "./reviewBanner";

export type LocationForm = { name: string; address: string; notifyThresholdText: string };

export type LocationField = "name" | "address" | "notifyThreshold";

/** What the form can send: the fields it edits, plus the time zone when creating. */
export type LocationRequestBody = Pick<UpdateLocationRequest, "name" | "address" | "notifyThreshold" | "timezone">;

/** Plain-language messages for the API's own rules (the shared schemas), one per field. */
const FIELD_MESSAGES: Record<LocationField, string> = {
  name: "Enter a name of at least 2 characters.",
  address: "Enter at least 2 characters, or leave the address empty.",
  notifyThreshold: "Enter a whole number from 1 to 20.",
};

export const emptyLocationForm: LocationForm = { name: "", address: "", notifyThresholdText: "2" };

export function locationFormFrom(location: ServiceLocationDto): LocationForm {
  return {
    name: location.name,
    address: location.address ?? "",
    notifyThresholdText: String(location.notifyThreshold),
  };
}

/**
 * Validates the Clinic tab's location form with the same schemas as the API (QM-67) and builds
 * the request. A new location takes the device's time zone, which decides when its queue day
 * starts; editing never changes it. An emptied address is cleared on edit and left out on create.
 */
export function buildLocationRequest(
  form: LocationForm,
  target: { mode: "create"; timezone: string | undefined } | { mode: "update" },
): { ok: true; body: LocationRequestBody } | { ok: false; errors: Partial<Record<LocationField | "_form", string>> } {
  const address = form.address.trim();
  const text = form.notifyThresholdText.trim();
  const fields = {
    name: form.name,
    notifyThreshold: text ? Number(text) : Number.NaN,
  };
  const parsed =
    target.mode === "create"
      ? CreateLocationRequestSchema.pick({ name: true, address: true, notifyThreshold: true, timezone: true }).safeParse({
          ...fields,
          ...(address ? { address } : {}),
          // A zone the API wouldn't accept is left out (the API's default applies): the form has
          // no time zone field, so the owner could not correct it.
          ...(CreateLocationRequestSchema.shape.timezone.safeParse(target.timezone).success
            ? { timezone: target.timezone }
            : {}),
        })
      : UpdateLocationRequestSchema.safeParse({ ...fields, address: address || null });

  if (!parsed.success) {
    const errors: Partial<Record<LocationField | "_form", string>> = {};
    for (const [field, message] of Object.entries(fieldErrors(parsed.error.issues))) {
      if (field in FIELD_MESSAGES) errors[field as LocationField] = FIELD_MESSAGES[field as LocationField];
      else errors._form = message;
    }
    return { ok: false, errors };
  }
  return { ok: true, body: parsed.data };
}

export type QueueDayState = "open" | "closedForToday" | "notAccepting";

/**
 * Whether a location is taking new tickets, and why not. The provider's switch comes first:
 * while it is off, reopening the day would not let anyone join. An open queue says visitors can
 * join only when they can see the clinic (QM-135); without a review status it says they can.
 */
export function queueDayStatus(
  location: Pick<ServiceLocationDto, "isQueueOpen" | "closedForToday">,
  reviewStatus?: ReviewStatus,
): {
  state: QueueDayState;
  text: string;
} {
  if (!location.isQueueOpen) return { state: "notAccepting", text: "Not accepting new patients." };
  if (location.closedForToday) return { state: "closedForToday", text: "Closed for today. Opens again tomorrow." };
  const text = {
    visible: "Open. Visitors can join the queue.",
    pending: "Open. Visitors can join once your clinic is approved.",
    hidden: "Open, but visitors can't see your clinic, so they can't join.",
  }[visitorAccess(reviewStatus)];
  return { state: "open", text };
}

/**
 * Said after the day is reopened. Reopen leaves the provider's switch alone, so while it is off
 * no one can join (QM-137); otherwise only visitors who can see the clinic can (QM-135).
 */
export function reopenedMessage(
  location: Pick<ServiceLocationDto, "isQueueOpen">,
  reviewStatus?: ReviewStatus,
): string {
  if (!location.isQueueOpen) return "Reopened, but not accepting new patients until Accepting patients is turned on.";
  return {
    visible: "Reopened. Visitors can join again.",
    pending: "Reopened. Visitors can join once your clinic is approved.",
    hidden: "Reopened, but visitors can't see your clinic, so they can't join.",
  }[visitorAccess(reviewStatus)];
}

/**
 * The last Close day or Reopen here, and the state it led to. Kept instead of its sentence, so the
 * sentence is worded at render time from the current location and review status (QM-144).
 */
export type QueueDayOutcome =
  | { action: "close-day"; state: QueueDayState; expired: number }
  | { action: "reopen"; state: QueueDayState };

/**
 * The desk's and Clinic tab's status line: the outcome of the last action while the location is
 * still in the state it led to, otherwise the plain status. Both follow a review status re-read.
 */
export function queueDayLine(
  location: Pick<ServiceLocationDto, "isQueueOpen" | "closedForToday">,
  reviewStatus: ReviewStatus | undefined,
  outcome: QueueDayOutcome | null,
): string {
  const status = queueDayStatus(location, reviewStatus);
  if (outcome?.state !== status.state) return status.text;
  return outcome.action === "reopen" ? reopenedMessage(location, reviewStatus) : closeDayMessage(outcome.expired);
}

export function closeDayMessage(expired: number): string {
  if (expired === 0) return "Closed for today. No one was waiting.";
  return `Closed for today. ${expired} waiting ${expired === 1 ? "ticket was" : "tickets were"} expired.`;
}
