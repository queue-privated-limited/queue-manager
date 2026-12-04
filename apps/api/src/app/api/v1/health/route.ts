import { NextResponse } from "next/server";
import { HealthResponseSchema } from "@qm/shared";
import { version } from "../../../../../package.json";

/**
 * Liveness & readiness check for Queue Manager API.
 */
export async function GET() {
  const payload = HealthResponseSchema.parse({
    status: "ok",
    service: "queue-manager-api",
    version,
    timestamp: new Date().toISOString(),
  });

  return NextResponse.json(payload, { status: 200 });
}
