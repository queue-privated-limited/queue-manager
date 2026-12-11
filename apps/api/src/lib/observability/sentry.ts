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
  // Parameters are formatted into the message, so they are error text too; an object could hold anything.
  if (event.logentry?.params) {
    event.logentry.params = event.logentry.params.map((param) =>
      typeof param === "string" ? redact(param) : param !== null && typeof param === "object" ? "[value]" : param,
    );
  }
  if (event.transaction) event.transaction = event.transaction.split("?")[0];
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
 * 2. a URL with credentials keeps only its origin, marked `scheme://[redacted]@host:port`;
 * 3. the value of a secret-named field (`password=`, `"api_key":"…"`, `Authorization: …`) and the
 *    word after an auth scheme (Bearer, Basic, Token) become [secret];
 * 4. per word: emails become [email], long token-like runs become [secret];
 * 5. phone-length digit runs become [number]; dates and short numbers stay, for debugging.
 *
 * Known limits, accepted: a bare (unquoted) value ends at whitespace or `&`, so
 * `password=two words` keeps `words`; an unlabelled secret under 20 characters, or one with no
 * separator (`password is x`), stays; credentials without `://` (`admin:pw@host`) are left to the
 * email check; a URL whose userinfo holds an unescaped quote, space or angle bracket ends before
 * its @; a URL password of digits then `?` (`admin:12?ab@db`, which reads as a port and a query)
 * is kept, as is a credentialed URL inside another URL's query (`?target=postgres://u:pw@db`); a token-like run starting with `/` is judged per path segment; non-ASCII digits and email
 * addresses with non-ASCII characters aren't recognised. Prisma errors keep only their first and
 * last line (prismaSummary) only when thrown as Prisma errors: code that wraps one in a new Error
 * must not copy its message.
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

/** The index of the first `/`, `?` or `#` from `start`, or the end. */
function authorityEnd(rest: string, start: number): number {
  let i = start;
  while (i < rest.length && !"/?#".includes(rest.charAt(i))) i++;
  return i;
}

/** `scheme://user:pass@host:port/path?query` keeps only `scheme://[redacted]@host:port`. */
function stripUrlCredentials(text: string): string {
  let out = "";
  let from = 0;
  for (let at = text.indexOf("://"); at !== -1; at = text.indexOf("://", from)) {
    let end = at + 3;
    while (end < text.length && !URL_END.includes(text.charAt(end)) && !isSpace(text.charAt(end))) end++;
    const rest = text.slice(at + 3, end);
    // Fail closed: the userinfo ends at the last @ before the query, even past a / or #, since a
    // password can hold either unescaped. Only a query (`?email=a@b.com`) holds an @ that isn't
    // userinfo. A path with an @ (`/users/@me`) can cost part of the host, so the host is marked
    // as inferred: `scheme://[redacted]@host`.
    const queryStart = rest.indexOf("?");
    const searchEnd = queryStart === -1 ? rest.length : queryStart;
    let userinfoEnd = searchEnd > 0 ? rest.lastIndexOf("@", searchEnd - 1) : -1;
    // A ? in the password: the authority (up to the first / ? or #) reads `user:Pa`, a colon not
    // followed by a port's digits, so the userinfo runs to the next @ anywhere after it.
    const authority = rest.slice(0, authorityEnd(rest, 0));
    if (userinfoEnd === -1 && !authority.startsWith("[") && /:\d*\D/.test(authority)) {
      userinfoEnd = rest.indexOf("@", authority.length);
    }
    if (userinfoEnd === -1) {
      out += text.slice(from, end);
    } else {
      out += `${text.slice(from, at + 3)}[redacted]@${rest.slice(userinfoEnd + 1, authorityEnd(rest, userinfoEnd + 1))}`;
    }
    from = end;
  }
  return out + text.slice(from);
}

/**
 * A field holds a credential if its name (case and `_.-` ignored, and a plural `s` or a number at
 * its end) contains a part or ends with an ending.
 */
const SECRET_NAME_PARTS = ["password", "passwd", "passphrase", "passcode", "secret", "credential", "apikey", "privatekey", "accesskey", "authorization"];
const SECRET_NAME_ENDINGS = ["token", "pwd", "pass", "auth", "cookie", "session", "sessionid", "otp", "otpcode", "pin", "jwt", "sig", "signature", "dsn"];
const AUTH_SCHEMES = new Set(["bearer", "basic", "token"]);
const QUOTES = "\"'`";
const OPENERS = "[({";
const CLOSERS = "])}";

const normalName = (word: string) => word.toLowerCase().replace(/[_.-]/g, "");

function isSecretName(word: string): boolean {
  const name = normalName(word);
  return [name, name.replace(/\d{1,8}$/, ""), name.replace(/s$/, "")].some(
    (n) => SECRET_NAME_PARTS.some((part) => n.includes(part)) || SECRET_NAME_ENDINGS.some((end) => n.endsWith(end)),
  );
}

/** Header-style fields whose whole line is the credential, whatever scheme it names. */
const isWholeLineName = (word: string) => normalName(word).includes("authorization") || normalName(word).endsWith("cookie");

const isNameChar = (c: string) => /[A-Za-z0-9_.-]/.test(c);

/** After a bare `basic` or `token`, a word only counts as a credential if it doesn't read as prose. */
const looksLikeCredential = (word: string) => word.length >= 6 && /[0-9A-Z_+/=.-]/.test(word);

function bareEnd(text: string, start: number): number {
  let j = start;
  while (j < text.length && !isSpace(text.charAt(j)) && text.charAt(j) !== "&") j++;
  return j;
}

/**
 * One left-to-right scan. A secret-named field followed by `:`, `=` or `=>` (its name optionally
 * quoted, as in JSON, or escape-quoted, as in JSON inside a string) has its value replaced, and so
 * has the word after an auth scheme.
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
      while (text.charAt(j) === "\\") j++;
      if (j < text.length && QUOTES.includes(text.charAt(j))) j++;
      j = skipSpace(text, j);
      if (text.charAt(j) === ":" || text.charAt(j) === "=") {
        j++;
        if (text.charAt(j) === ">") j++;
        valueStart = skipSpace(text, j);
      }
    }
    const scheme = word.toLowerCase();
    if (valueStart === -1 && AUTH_SCHEMES.has(scheme) && isSpace(text.charAt(i))) {
      const next = skipSpace(text, i);
      if (scheme === "bearer" || looksLikeCredential(text.slice(next, bareEnd(text, next)))) valueStart = next;
    }
    if (valueStart === -1 || valueStart >= text.length) continue;
    const value = secretValue(text, valueStart, isWholeLineName(word));
    out += text.slice(i, valueStart) + value.replacement;
    i = value.end;
  }
  return out;
}

/** The index just past the quoted string opening at `start` (or the end of the text). */
function quotedEnd(text: string, start: number): number {
  const quote = text.charAt(start);
  let j = start + 1;
  while (j < text.length && text.charAt(j) !== quote) j += text.charAt(j) === "\\" ? 2 : 1;
  return Math.min(j + 1, text.length);
}

/**
 * The value starting at `start`, and what replaces it:
 * - quoted (`"…"`, or `\"…\"` inside a string): to its closing quote, or the end of the text;
 * - a list or object (`[…]`, `{…}`, `(…)`): to its matching bracket, quotes respected, or the end;
 * - an Authorization or cookie header: to the end of its line;
 * - otherwise: to the next whitespace or `&`; a bare auth scheme takes the value after it too.
 */
function secretValue(text: string, start: number, toEndOfLine: boolean): { end: number; replacement: string } {
  const first = text.charAt(start);
  // JSON inside a string, once or more: the value closes at a quote behind the same run of backslashes.
  let escapes = 0;
  while (text.charAt(start + escapes) === "\\") escapes++;
  if (escapes > 0 && start + escapes < text.length && QUOTES.includes(text.charAt(start + escapes))) {
    const quote = text.charAt(start + escapes);
    const open = text.slice(start, start + escapes + 1);
    let run = 0;
    for (let j = start + escapes + 1; j < text.length; j++) {
      const c = text.charAt(j);
      if (c === quote && run === escapes) return { end: j + 1, replacement: `${open}[secret]${open}` };
      run = c === "\\" ? run + 1 : 0;
    }
    return { end: text.length, replacement: `${open}[secret]` };
  }
  if (QUOTES.includes(first)) {
    const end = quotedEnd(text, start);
    const closed = end - 1 > start && text.charAt(end - 1) === first;
    return { end, replacement: `${first}[secret]${closed ? first : ""}` };
  }
  if (OPENERS.includes(first)) {
    let depth = 0;
    let j = start;
    while (j < text.length) {
      const c = text.charAt(j);
      if (QUOTES.includes(c)) {
        j = quotedEnd(text, j);
        continue;
      }
      if (OPENERS.includes(c)) depth++;
      else if (CLOSERS.includes(c) && --depth === 0) return { end: j + 1, replacement: "[secret]" };
      j++;
    }
    return { end: text.length, replacement: "[secret]" };
  }
  if (toEndOfLine) {
    const newline = text.indexOf("\n", start);
    return { end: newline === -1 ? text.length : newline, replacement: "[secret]" };
  }
  const end = bareEnd(text, start);
  if (AUTH_SCHEMES.has(text.slice(start, end).toLowerCase()) && isSpace(text.charAt(end))) {
    const next = skipSpace(text, end);
    if (next < text.length) return { end: secretValue(text, next, false).end, replacement: "[secret]" };
  }
  return { end, replacement: "[secret]" };
}

/** A word: the text between whitespace (never longer than the capped text). */
const WORD = /\S{1,8192}/g;
/** An email, its @ written out or URL-encoded (`%40`). */
const EMAIL = /[\w.+-]{1,64}(?:@|%40)[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/gi;
/** Characters of API keys, hex, base64 and JWT parts; `.`, `:` and `=` split runs, a leading `/` marks a path. */
const TOKEN_RUN = /[A-Za-z0-9_+/-]{20,8192}/g;

function redactTokenRun(run: string): string {
  // A path keeps its readable segments: only a token-like segment goes.
  if (run.startsWith("/")) return run.split("/").map((segment) => (isTokenLike(segment) ? "[secret]" : segment)).join("/");
  return isTokenLike(run) ? "[secret]" : run;
}

/** Database ids (`@default(cuid())`) aren't credentials: access is checked by owner (QM-130, QM-150). */
const CUID = /^c[a-z0-9]{24}$/;

/**
 * 20+ characters with both letters and digits, or both cases in short lowercase stretches
 * (random text), not the words of an identifier such as PrismaClientValidationError.
 */
function isTokenLike(run: string): boolean {
  if (run.length < 20 || CUID.test(run)) return false;
  if (/[A-Za-z]/.test(run) && /\d/.test(run)) return true;
  if (!/[a-z]/.test(run) || !/[A-Z]/.test(run)) return false;
  const lowerStretches = run.match(/[a-z]{1,8192}/g) ?? [];
  const lowerLetters = lowerStretches.reduce((sum, stretch) => sum + stretch.length, 0);
  return lowerLetters / lowerStretches.length < 3;
}

/**
 * 9+ digits with up to 5 phone-style separators (space, tab, dash, en dash, dot, brackets) between
 * any two, on one line. Each repeat takes a digit, so matching stays linear on any input.
 */
const DIGIT_RUN = /\+?\(?\d(?:[ \t().\u2013-]{0,5}\d){8,}/g;
/** A real calendar date, so a phone number written 9876-54-3210 isn't kept as one. */
const DATE_LIKE = /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?!\d)/;

/** Phone numbers have 9+ digits; dates and short numbers (ports, IPs, counts) are kept for debugging. */
function redactNumbers(text: string): string {
  return text.replace(DIGIT_RUN, (run) => {
    // Keep a leading date, but still check what follows it ("2026-12-07 9876543210").
    if (DATE_LIKE.test(run)) return run.slice(0, 10) + redactNumbers(run.slice(10));
    return "[number]";
  });
}
