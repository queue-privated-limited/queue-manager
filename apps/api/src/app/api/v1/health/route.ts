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
    // Lets the deploy workflow confirm production serves the commit it just migrated (QM-61).
    commit: process.env.RENDER_GIT_COMMIT || undefined,
    timestamp: new Date().toISOString(),
  });

  return NextResponse.json(payload, { status: 200 });
}
