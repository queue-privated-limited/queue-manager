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

/** A URL with any scheme (https, postgresql, ...); brackets and quotes end it. */
const URL_LIKE = /\b[a-z][a-z\d+.-]*:\/\/[^\s"'`<>()]+/gi;
/**
 * An Authorization header's value: a scheme and a credential-shaped run of 8+ characters, so prose
 * such as "Unexpected token u in JSON" or "basic plan" stays readable.
 */
const AUTH_SCHEME = /\b(Bearer|Basic|Token)\s+[\w.~+/=-]{8,}/gi;
/** `api_key=...`, `"password": "..."`, `auth_token: ...` and the like. */
const SECRET_FIELD =
  /\b([\w-]*(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|signature))(["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi;
/** 32+ letters, digits, `_` and `-` with both a letter and a digit: API keys, account SIDs, UUIDs. */
const TOKEN_LIKE = /[\w-]{32,}/g;

/** Longer text is cut before redacting, which also bounds what reaches Sentry. */
const REDACT_MAX = 4096;

/** A URL keeps only its scheme and host: credentials, path and query can carry secrets (QM-151). */
function urlOrigin(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "[url]";
  }
}

/**
 * Phone numbers have 9+ digits; dates and short numbers (ports, IPs, counts) are kept for debugging.
 * Secret-like text goes first (QM-151): a URL's credentials, path and query; Authorization values;
 * fields named like a token, secret, password or key; and long token-like runs. Best effort: a short
 * secret with no such name or scheme beside it isn't recognised.
 */
export function redact(text: string): string {
  // The patterns above are quadratic on long runs that don't match; error text is short, so cap it.
  const capped = text.length > REDACT_MAX ? `${text.slice(0, REDACT_MAX)}…[truncated]` : text;
  return capped
    .replace(URL_LIKE, urlOrigin)
    .replace(AUTH_SCHEME, "$1 [secret]")
    .replace(SECRET_FIELD, "$1$2[secret]")
    .replace(TOKEN_LIKE, (run) => (/\d/.test(run) && /[a-z]/i.test(run) ? "[secret]" : run))
    .replace(EMAIL, "[email]")
    .replace(DIGIT_RUN, (run) => {
      // Keep a leading date, but still check what follows it ("2026-12-07 9876543210").
      if (DATE_LIKE.test(run)) return run.slice(0, 10) + redact(run.slice(10));
      return run.replace(/\D/g, "").length >= 9 ? "[number]" : run;
    });
}
