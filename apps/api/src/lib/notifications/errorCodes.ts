import { NotificationErrorCodeSchema, type NotificationErrorCode } from "@qm/shared";

/** A provider's non-2xx answer, as a fixed code; the status itself goes to the server log only. */
export function httpErrorCode(status: number): NotificationErrorCode {
  return status >= 400 && status < 500 ? "PROVIDER_REJECTED" : "PROVIDER_UNAVAILABLE";
}

/** A send that threw: only its kind is kept, never its text (QM-151). */
export function thrownErrorCode(err: unknown): NotificationErrorCode {
  const name = err instanceof Error ? err.name : "";
  return name === "TimeoutError" || name === "AbortError" ? "PROVIDER_TIMEOUT" : "SEND_FAILED";
}

/** Before QM-151 a provider's HTTP failure was stored as `TWILIO_HTTP_<status>` or `PUSH_HTTP_<status>`. */
const LEGACY_HTTP = /^(?:TWILIO|PUSH)_HTTP_(\d{3})$/;

/**
 * Any stored or provider-given value as one of the fixed codes: a code passes through, an older
 * row's HTTP code keeps its class, and any other text (an error's or a provider's own) becomes
 * `SEND_FAILED`. Used when a log row is written and again when it is read, since rows written
 * before QM-151 may hold raw text.
 */
export function toNotificationErrorCode(value: string | null | undefined): NotificationErrorCode {
  const parsed = NotificationErrorCodeSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  const http = typeof value === "string" ? LEGACY_HTTP.exec(value) : null;
  return http ? httpErrorCode(Number(http[1])) : "SEND_FAILED";
}
