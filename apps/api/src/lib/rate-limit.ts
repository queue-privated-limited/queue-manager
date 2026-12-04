import { isIP } from "node:net";

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

/** How often expired buckets are swept, so rotating keys can't grow memory without bound (QM-34). */
const SWEEP_INTERVAL_MS = 60_000;
let lastSweepAt = 0;

function sweepExpired(now: number): void {
  if (now - lastSweepAt < SWEEP_INTERVAL_MS) return;
  lastSweepAt = now;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

/**
 * Simple in-memory fixed-window rate limiter for auth & sensitive endpoints.
 */
export function checkRateLimit(
  key: string,
  limit = 20,
  windowMs = 60_000,
): { allowed: boolean; remaining: number; resetAt: number } {
  const now = Date.now();
  sweepExpired(now);
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    const resetAt = now + windowMs;
    buckets.set(key, { count: 1, resetAt });
    return { allowed: true, remaining: limit - 1, resetAt };
  }

  if (existing.count >= limit) {
    return { allowed: false, remaining: 0, resetAt: existing.resetAt };
  }

  existing.count += 1;
  return {
    allowed: true,
    remaining: limit - existing.count,
    resetAt: existing.resetAt,
  };
}

/**
 * Gives back one slot taken by checkRateLimit() in the current window. Lets a caller reserve
 * a slot before slow work (atomically, so concurrent requests can't all slip under the limit)
 * and refund it when the outcome shouldn't count, e.g. a successful login (QM-34).
 */
export function refundRateLimit(key: string): void {
  const bucket = buckets.get(key);
  if (bucket && bucket.resetAt > Date.now() && bucket.count > 0) bucket.count -= 1;
}

/**
 * Header set by the trusted edge proxy with the real client IP.
 *
 * Render sits behind Cloudflare, which sets `CF-Connecting-IP` to the real client and rejects
 * requests that try to set it themselves (measured on the live service, QM-34). Never use
 * `X-Forwarded-For`: Render keeps client-supplied entries on the left, so it can be spoofed.
 * Hosts behind a different proxy set TRUSTED_CLIENT_IP_HEADER to the header that proxy sets.
 */
const DEFAULT_TRUSTED_CLIENT_IP_HEADER = "cf-connecting-ip";

export function getClientIp(request: Request): string {
  const header = (process.env.TRUSTED_CLIENT_IP_HEADER || DEFAULT_TRUSTED_CLIENT_IP_HEADER).toLowerCase();
  const value = request.headers.get(header)?.trim();
  // A single, well-formed IP only; anything else (lists, junk) is not trusted.
  if (!value) return "unknown";
  const version = isIP(value);
  if (version === 4) return value;
  if (version === 6) return ipv6RateLimitKey(value);
  return "unknown";
}

/**
 * IPv6 clients are keyed on their /64: one host or VPS usually controls the whole prefix,
 * so full addresses would let it rotate through 2^64 fresh buckets (QM-34).
 * IPv4-mapped addresses (::ffff:a.b.c.d) are keyed as plain IPv4.
 */
function ipv6RateLimitKey(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped?.[1] && isIP(mapped[1]) === 4) return mapped[1];
  const [head = "", tail] = address.toLowerCase().split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = tail ? tail.split(":") : [];
  const zeros = Array(8 - headParts.length - tailParts.length).fill("0");
  const hextets = tail === undefined ? headParts : [...headParts, ...zeros, ...tailParts];
  // Normalise each hextet (drop leading zeros) so equivalent spellings share a key.
  return `${hextets.slice(0, 4).map((h) => parseInt(h || "0", 16).toString(16)).join(":")}::/64`;
}

export function resetRateLimiterForTests(): void {
  buckets.clear();
  lastSweepAt = 0;
}

export function bucketCountForTests(): number {
  return buckets.size;
}
