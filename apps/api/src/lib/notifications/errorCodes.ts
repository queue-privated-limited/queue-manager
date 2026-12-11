import { NotificationErrorCodeSchema, type NotificationErrorCode } from "@qm/shared";

/** A provider's non-2xx answer, as a fixed code; the status itself goes to the server log only. */
export function httpErrorCode(status: number): NotificationErrorCode {
  return status >= 400 && status < 500 ? "PROVIDER_REJECTED" : "PROVIDER_UNAVAILABLE";
}

/** A send that threw: only its kind is kept, never its text (QM-151). Never throws. */
export function thrownErrorCode(err: unknown): NotificationErrorCode {
  const { errorName } = thrownErrorFacts(err);
  return errorName === "TimeoutError" || errorName === "AbortError" ? "PROVIDER_TIMEOUT" : "SEND_FAILED";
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

/** What may be reported about a thrown send: fixed-shape facts only, never message text (QM-151). */
export interface ThrownErrorFacts {
  /** The error's class name (`TypeError`, `TimeoutError`), or `Unknown` if it isn't a plain word. */
  errorName: string;
  /** A system error code (`ECONNREFUSED`, `UND_ERR_CONNECT_TIMEOUT`) from the error or its cause. */
  systemCode: string | null;
}

const ERROR_NAME = /^[A-Za-z]{1,40}$/;
const SYSTEM_CODE = /^[A-Z][A-Z0-9_]{1,39}$/;

/**
 * The facts the server log and Sentry get about a send that threw. Messages are never read: free
 * text can quote URLs, credentials or a message body, and no pattern list scrubs it reliably. Only
 * values of a fixed shape are kept. Never throws, whatever was thrown.
 */
export function thrownErrorFacts(err: unknown): ThrownErrorFacts {
  try {
    const name = err instanceof Error ? err.name : "";
    const codeOf = (e: unknown) =>
      typeof e === "object" && e !== null && "code" in e ? (e as { code: unknown }).code : undefined;
    const code = codeOf(err) ?? (err instanceof Error ? codeOf(err.cause) : undefined);
    return {
      errorName: typeof name === "string" && ERROR_NAME.test(name) ? name : "Unknown",
      systemCode: typeof code === "string" && SYSTEM_CODE.test(code) ? code : null,
    };
  } catch {
    return { errorName: "Unknown", systemCode: null };
  }
}
