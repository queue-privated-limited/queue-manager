import { NextResponse } from "next/server";
import { checkSchema, decodeMigrationNames } from "@/lib/health/schemaReadiness";
import { getPrisma } from "@/lib/prisma";

/**
 * Readiness: can the API reach its database (QM-66), and has that database had every migration
 * this build was shipped with (QM-106)? For the uptime monitor and the deploy workflow, not
 * Render's health check: /health stays database-free, because Neon's free tier sleeps when idle and
 * takes a few seconds to wake, which must not fail a deploy or restart a healthy API.
 *
 * A database that is ahead of the code is ready: a release migrates first and deploys second.
 */
export const dynamic = "force-dynamic";

/** Generous enough for a Neon cold start (a check after a quiet period wakes it); slower counts as unreachable. */
export const READY_TIMEOUT_MS = 8_000;

const NO_STORE = { "Cache-Control": "no-store" };

const unavailable = (body: { db: "connected" | "unreachable"; schema?: "behind" | "unknown" }) =>
  NextResponse.json({ status: "unavailable", ...body }, { status: 503, headers: NO_STORE });

export async function GET() {
  // Written out in full: Next.js replaces exactly this expression with the list while building
  // (next.config.ts). The name is BUNDLED_MIGRATIONS_ENV in bundledMigrations.ts.
  const bundled = decodeMigrationNames(process.env.QM_BUNDLED_MIGRATIONS);

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const check = await Promise.race([
      checkSchema(getPrisma(), bundled ?? []),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("database check timed out")), READY_TIMEOUT_MS);
      }),
    ]);
    if (bundled === undefined) {
      // A build that recorded no list cannot show its schema is in place, so it is not ready.
      console.error("[health/ready] this build has no migration list (QM_BUNDLED_MIGRATIONS)");
      return unavailable({ db: "connected", schema: "unknown" });
    }
    if (check.state === "behind") {
      // The names go to Render's logs; the response says only that the schema is behind.
      console.error("[health/ready] database schema is behind this build; not applied:", check.missing.join(", "));
      return unavailable({ db: "connected", schema: "behind" });
    }
    return NextResponse.json({ status: "ok", db: "connected", schema: "current" }, { status: 200, headers: NO_STORE });
  } catch (error) {
    // Logged for Render's logs; the response never exposes connection details.
    console.error("[health/ready] database unreachable:", error instanceof Error ? error.message : error);
    return unavailable({ db: "unreachable" });
  } finally {
    if (timer) clearTimeout(timer);
  }
}
