import { NextResponse, type NextRequest } from "next/server";
import { corsHeadersFor, parseAllowedOrigins } from "./lib/cors";

/**
 * Next.js 16 proxy (formerly middleware): applies the CORS allowlist to /api/v1/*.
 * Requests without an Origin header (native apps, curl, health checks) pass through untouched.
 */
export function proxy(request: NextRequest): NextResponse {
  const origin = request.headers.get("origin");
  if (!origin) return NextResponse.next();

  const headers = corsHeadersFor(origin, parseAllowedOrigins(process.env.CORS_ALLOWED_ORIGINS));

  if (request.method === "OPTIONS" && request.headers.has("access-control-request-method")) {
    // Preflight: allowed origins get the allow headers; others get none, so the browser blocks the call.
    return new NextResponse(null, { status: 204, headers: headers ?? { Vary: "Origin" } });
  }

  const response = NextResponse.next();
  response.headers.set("Vary", "Origin");
  if (headers) {
    for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
  }
  return response;
}

export const config = {
  matcher: "/api/v1/:path*",
};
