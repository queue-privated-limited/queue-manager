import { NextResponse } from "next/server";
import { HealthResponseSchema } from "@qm/shared";

/**
 * Liveness & readiness check for Queue Manager API.
 */
export async function GET() {
  const payload = HealthResponseSchema.parse({
    status: "ok",
    service: "queue-manager-api",
    version: "0.1.0",
    timestamp: new Date().toISOString(),
  });

  return NextResponse.json(payload, { status: 200 });
}
