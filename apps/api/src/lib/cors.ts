/**
 * CORS for browser clients (ADR-002). Only origins listed in CORS_ALLOWED_ORIGINS
 * are echoed back. There is no wildcard and no credentials, because auth is a
 * Bearer token. CORS only tells browsers what they may read; server-side
 * auth/RBAC remains the real enforcement.
 */

const ALLOWED_METHODS = "GET, POST, PATCH, DELETE, OPTIONS";
const ALLOWED_HEADERS = "Authorization, Content-Type";
const PREFLIGHT_MAX_AGE_SECONDS = "600";

/**
 * Parses a comma-separated origin list. Entries are lowercased, because browsers send
 * lowercase scheme/host. Blanks, trailing slashes, "*" and "null" are dropped.
 */
export function parseAllowedOrigins(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/, "").toLowerCase())
      .filter((origin) => origin !== "" && origin !== "*" && origin !== "null"),
  );
}

/** CORS response headers for an allowed origin, or null when the origin isn't allowed. */
export function corsHeadersFor(
  origin: string | null,
  allowed: ReadonlySet<string>,
): Record<string, string> | null {
  if (!origin || !allowed.has(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": ALLOWED_METHODS,
    "Access-Control-Allow-Headers": ALLOWED_HEADERS,
    "Access-Control-Max-Age": PREFLIGHT_MAX_AGE_SECONDS,
    Vary: "Origin",
  };
}
