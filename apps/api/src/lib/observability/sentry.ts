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
  // Parameters are formatted into the message, so they are error text too.
  if (event.logentry?.params) {
    event.logentry.params = event.logentry.params.map((param) => (typeof param === "string" ? redact(param) : param));
  }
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

/** The longest text kept from one field. Longer text is cut at a whitespace and marked. */
export const MAX_TEXT_LENGTH = 4096;
const TRUNCATED = "[truncated]";

/**
 * Error text loses credentials and personal data before it leaves for Sentry (QM-66, QM-160).
 * Each pass is a linear scan, or a pattern whose repeats are all bounded, over text capped at
 * MAX_TEXT_LENGTH, so no input can make it slow:
 * 1. cap the text, dropping a word the cap cuts, since half a secret is still a secret;
 * 2. a URL with credentials keeps only its origin;
 * 3. the value of a secret-named field (`password=`, `"api_key":"…"`, `Authorization: …`) and the
 *    word after an auth scheme (Bearer, Basic, Token) become [secret];
 * 4. per word: emails become [email], long token-like runs become [secret];
 * 5. phone-length digit runs become [number]; dates and short numbers stay, for debugging.
 */
export function redact(text: string): string {
  const kept = cap(text);
  const scrubbed = redactSecretValues(stripUrlCredentials(kept)).replace(WORD, (word) =>
    word.replace(EMAIL, "[email]").replace(TOKEN_RUN, redactTokenRun),
  );
  const out = redactNumbers(scrubbed);
  // Marked after redaction, so an unclosed quoted secret can't swallow the mark.
  if (kept.length === text.length) return out;
  return out ? `${out} ${TRUNCATED}` : TRUNCATED;
}

const isSpace = (c: string) => /\s/.test(c);

function skipSpace(text: string, i: number): number {
  while (i < text.length && isSpace(text.charAt(i))) i++;
  return i;
}

function cap(text: string): string {
  if (text.length <= MAX_TEXT_LENGTH) return text;
  let end = MAX_TEXT_LENGTH;
  if (!isSpace(text.charAt(end))) while (end > 0 && !isSpace(text.charAt(end - 1))) end--;
  return text.slice(0, end).trimEnd();
}

const URL_END = "\"'`<>";

/** `scheme://user:pass@host:port/path?query` keeps only `scheme://host:port`. */
function stripUrlCredentials(text: string): string {
  let out = "";
  let from = 0;
  for (let at = text.indexOf("://"); at !== -1; at = text.indexOf("://", from)) {
    let end = at + 3;
    while (end < text.length && !URL_END.includes(text.charAt(end)) && !isSpace(text.charAt(end))) end++;
    const rest = text.slice(at + 3, end);
    // The last @: a password can hold an unescaped @ or /, so the host is what follows the last one.
    const userinfoEnd = rest.lastIndexOf("@");
    if (userinfoEnd === -1) {
      out += text.slice(from, end);
    } else {
      let hostEnd = userinfoEnd + 1;
      while (hostEnd < rest.length && !"/?#".includes(rest.charAt(hostEnd))) hostEnd++;
      out += text.slice(from, at + 3) + rest.slice(userinfoEnd + 1, hostEnd);
    }
    from = end;
  }
  return out + text.slice(from);
}

/** A field holds a credential if its name (case and `_.-` ignored) contains a part or ends with an ending. */
const SECRET_NAME_PARTS = ["password", "passwd", "passphrase", "secret", "credential", "apikey", "privatekey", "accesskey", "authorization"];
const SECRET_NAME_ENDINGS = ["token", "pwd", "pass", "auth", "cookie", "session", "sessionid", "otp", "jwt", "signature", "dsn"];
const AUTH_SCHEMES = new Set(["bearer", "basic", "token"]);
const QUOTES = "\"'`";

function isSecretName(word: string): boolean {
  const name = word.toLowerCase().replace(/[_.-]/g, "");
  return SECRET_NAME_PARTS.some((part) => name.includes(part)) || SECRET_NAME_ENDINGS.some((end) => name.endsWith(end));
}

const isNameChar = (c: string) => /[A-Za-z0-9_.-]/.test(c);

/**
 * One left-to-right scan. A secret-named field followed by `:` or `=` (its name optionally quoted,
 * as in JSON) has its value replaced, and so has the word after an auth scheme.
 */
function redactSecretValues(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (!isNameChar(text.charAt(i))) {
      out += text.charAt(i++);
      continue;
    }
    const start = i;
    while (i < text.length && isNameChar(text.charAt(i))) i++;
    const word = text.slice(start, i);
    out += word;
    let valueStart = -1;
    if (isSecretName(word)) {
      let j = i;
      if (j < text.length && QUOTES.includes(text.charAt(j))) j++;
      j = skipSpace(text, j);
      if (text.charAt(j) === ":" || text.charAt(j) === "=") {
        j = skipSpace(text, j + 1);
        // The value can sit in a list or an object: `"authorization":["Bearer …"]`.
        while (j < text.length && "[({".includes(text.charAt(j))) j = skipSpace(text, j + 1);
        valueStart = j;
      }
    }
    if (valueStart === -1 && AUTH_SCHEMES.has(word.toLowerCase()) && isSpace(text.charAt(i))) valueStart = skipSpace(text, i);
    if (valueStart === -1 || valueStart >= text.length) continue;
    const value = secretValue(text, valueStart, word.toLowerCase().endsWith("cookie"));
    out += text.slice(i, valueStart) + value.replacement;
    i = value.end;
  }
  return out;
}

/**
 * The value starting at `start`: a quoted one runs to its closing quote (or the end of the text),
 * a bare one to the next whitespace or `&`, a cookie header's to the end of its line. A bare auth
 * scheme takes the value after it too.
 */
function secretValue(text: string, start: number, toEndOfLine: boolean): { end: number; replacement: string } {
  const quote = text.charAt(start);
  if (QUOTES.includes(quote)) {
    let j = start + 1;
    while (j < text.length && text.charAt(j) !== quote) j += text.charAt(j) === "\\" ? 2 : 1;
    if (j >= text.length) return { end: text.length, replacement: `${quote}[secret]` };
    return { end: j + 1, replacement: `${quote}[secret]${quote}` };
  }
  let j = start;
  while (j < text.length && (toEndOfLine ? text.charAt(j) !== "\n" : !isSpace(text.charAt(j)) && text.charAt(j) !== "&")) j++;
  if (AUTH_SCHEMES.has(text.slice(start, j).toLowerCase()) && isSpace(text.charAt(j))) {
    const next = skipSpace(text, j);
    if (next < text.length) return { end: secretValue(text, next, false).end, replacement: "[secret]" };
  }
  return { end: j, replacement: "[secret]" };
}

/** A word: the text between whitespace (never longer than the capped text). */
const WORD = /\S{1,8192}/g;
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g;
/** Characters of API keys, hex, base64 and JWT parts; `.`, `:` and `=` split runs, a leading `/` marks a path. */
const TOKEN_RUN = /[A-Za-z0-9_+/-]{20,8192}/g;

function redactTokenRun(run: string): string {
  // A path keeps its readable segments: only a token-like segment goes.
  if (run.startsWith("/")) return run.split("/").map((segment) => (isTokenLike(segment) ? "[secret]" : segment)).join("/");
  return isTokenLike(run) ? "[secret]" : run;
}

/**
 * 20+ characters with both letters and digits, or both cases in short lowercase stretches
 * (random text), not the words of an identifier such as PrismaClientValidationError.
 */
function isTokenLike(run: string): boolean {
  if (run.length < 20) return false;
  if (/[A-Za-z]/.test(run) && /\d/.test(run)) return true;
  if (!/[a-z]/.test(run) || !/[A-Z]/.test(run)) return false;
  const lowerStretches = run.match(/[a-z]{1,8192}/g) ?? [];
  const lowerLetters = lowerStretches.reduce((sum, stretch) => sum + stretch.length, 0);
  return lowerLetters / lowerStretches.length < 3;
}

/** A run of digits with phone-style separators (space, tab, dash, dot, brackets) on one line. */
const DIGIT_RUN = /\+?[\d(][\d \t().-]{6,64}\d/g;
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}/;

/** Phone numbers have 9+ digits; dates and short numbers (ports, IPs, counts) are kept for debugging. */
function redactNumbers(text: string): string {
  return text.replace(DIGIT_RUN, (run) => {
    // Keep a leading date, but still check what follows it ("2026-12-07 9876543210").
    if (DATE_LIKE.test(run)) return run.slice(0, 10) + redactNumbers(run.slice(10));
    return run.replace(/\D/g, "").length >= 9 ? "[number]" : run;
  });
}
