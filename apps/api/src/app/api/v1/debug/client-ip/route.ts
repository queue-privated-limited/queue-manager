import { NextResponse } from "next/server";

/**
 * TEMPORARY (QM-34): echoes the caller's own IP-related request headers so we can see how
 * Render's proxy sets them. Reveals nothing beyond the caller's own request. Remove after use.
 */
const HEADERS = [
  "x-forwarded-for",
  "x-real-ip",
  "true-client-ip",
  "cf-connecting-ip",
  "x-forwarded-proto",
  "x-forwarded-host",
  "forwarded",
  "rndr-id",
];

export async function GET(request: Request) {
  const headers = Object.fromEntries(HEADERS.map((h) => [h, request.headers.get(h)]));
  return NextResponse.json({ headers }, { status: 200, headers: { "Cache-Control": "no-store" } });
}
