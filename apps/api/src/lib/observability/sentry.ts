import type { ErrorEvent } from "@sentry/nextjs";

/**
 * Sentry settings for the API (QM-66). Off unless SENTRY_DSN is set, so local runs and tests
 * send nothing. Errors only (no performance tracing), within the free tier.
 */
export function sentryOptions(env: Record<string, string | undefined> = process.env) {
  const dsn = env.SENTRY_DSN?.trim();
  if (!dsn) return null;
  return {
    dsn,
    environment: env.SENTRY_ENVIRONMENT || env.NODE_ENV || "production",
    // The deployed commit (QM-61), so an error points at the exact code that threw it.
    release: env.RENDER_GIT_COMMIT || undefined,
    tracesSampleRate: 0,
    // With no tracing there are no spans to record, so the SDK does not hook module loading (QM-105).
    enableRuntimeChannelInjection: false,
    sendDefaultPii: false,
    debug: env.SENTRY_DEBUG === "1",
    beforeSend: scrubEvent,
  };
}

/**
 * Patient data never leaves for Sentry: request bodies (names, phone numbers), headers (tokens),
 * cookies and query strings are dropped; the method and path stay, for context.
 */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  if (event.request) {
    const url = event.request.url?.split("?")[0];
    event.request = { method: event.request.method, ...(url ? { url } : {}) };
  }
  // Next.js adds the request path (with any query string) as a context of its own.
  const nextjs = event.contexts?.nextjs as { request_path?: unknown } | undefined;
  if (nextjs && typeof nextjs.request_path === "string") nextjs.request_path = nextjs.request_path.split("?")[0];
  delete event.user;
  delete event.extra;
  // Breadcrumbs can carry logged values; error text can quote query arguments (Prisma does).
  delete event.breadcrumbs;
  if (event.message) event.message = redact(event.message);
  if (event.logentry?.message) event.logentry.message = redact(event.logentry.message);
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = redact(ex.type?.startsWith("Prisma") ? prismaSummary(ex.value) : ex.value);
    // Local variables are off by default; clear them anyway, in case an integration adds them.
    for (const frame of ex.stacktrace?.frames ?? []) delete frame.vars;
  }
  return event;
}

/**
 * Prisma errors can quote the whole query, arguments included (a patient's name, free text that no
 * pattern can recognize). Keep only the first line (the operation) and the last (the cause).
 */
export function prismaSummary(value: string): string {
  const lines = value.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length <= 2) return lines.join(" ");
  return `${lines[0]} … ${lines[lines.length - 1]}`;
}

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
/** A run of digits with phone-style separators (space, tab, dash, dot, brackets) on one line. */
const DIGIT_RUN = /\+?[\d(][\d \t().-]{6,}\d/g;
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}/;

/** Phone numbers have 9+ digits; dates and short numbers (ports, IPs, counts) are kept for debugging. */
export function redact(text: string): string {
  return text
    .replace(EMAIL, "[email]")
    .replace(DIGIT_RUN, (run) => {
      // Keep a leading date, but still check what follows it ("2026-12-07 9876543210").
      if (DATE_LIKE.test(run)) return run.slice(0, 10) + redact(run.slice(10));
      return run.replace(/\D/g, "").length >= 9 ? "[number]" : run;
    });
}
