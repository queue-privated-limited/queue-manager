import { NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";

/**
 * Readiness (QM-66): can the API reach its database? For the uptime monitor, not Render's health
 * check: /health stays database-free, because Neon's free tier sleeps when idle and takes a few
 * seconds to wake, which must not fail a deploy or restart a healthy API.
 */
export const dynamic = "force-dynamic";

/** Generous enough for a Neon cold start (hourly checks always wake it); slower counts as unreachable. */
export const READY_TIMEOUT_MS = 8_000;

export async function GET() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      getPrisma().$queryRaw`SELECT 1`,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("database check timed out")), READY_TIMEOUT_MS);
      }),
    ]);
    return NextResponse.json({ status: "ok", db: "connected" }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    // Logged for Render's logs; the response never exposes connection details.
    console.error("[health/ready] database unreachable:", error instanceof Error ? error.message : error);
    return NextResponse.json(
      { status: "unavailable", db: "unreachable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}
