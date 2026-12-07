import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

/**
 * Error-tracking check (QM-66): throws on purpose, so a deploy can prove that an unhandled error
 * from the running API reaches Sentry. Off (404) unless SENTRY_TEST_TOKEN is set on the service
 * to at least MIN_TOKEN_LENGTH characters and the caller sends the same value in
 * `x-sentry-test-token`. The route is not secret, only gated: its 404 differs from an unknown path's.
 */
export const dynamic = "force-dynamic";

/** A shorter token counts as not set, so a guessable value cannot turn the route on. */
export const MIN_TOKEN_LENGTH = 32;

const NOT_FOUND = { error: { code: "NOT_FOUND", message: "Not found" } };

function sameToken(expected: string, given: string): boolean {
  // Hashing first gives timingSafeEqual two buffers of equal length whatever was sent.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(expected), digest(given));
}

export async function POST(request: Request) {
  const expected = process.env.SENTRY_TEST_TOKEN?.trim();
  const given = request.headers.get("x-sentry-test-token");
  if (!expected || expected.length < MIN_TOKEN_LENGTH || !given || !sameToken(expected, given)) {
    return NextResponse.json(NOT_FOUND, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  throw new Error(`Sentry test error ${new Date().toISOString()}`);
}
