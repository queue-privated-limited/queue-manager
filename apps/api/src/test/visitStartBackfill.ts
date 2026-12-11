import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrismaClient } from "../../generated/prisma/client";

const MIGRATION = join(__dirname, "../../prisma/migrations/20261211090000_add_visit_started_at/migration.sql");

/**
 * QM-170: the backfill's transaction time limit. The temporary table and the pg_temp check below
 * need one connection for every step, so the transaction must be interactive (Prisma 7 runs a
 * batched `$transaction([...])` under the same limit). Prisma's 5 s default is not a budget anyone
 * chose: with several gates sharing one machine the insights suite's setup ran past it. The suites
 * calling this give their setup hooks 60 s at most, so the transaction gets the same 60 s: a slow
 * machine is then bounded by the hook's limit, and a genuinely stuck backfill still fails.
 */
const BACKFILL_TRANSACTION = { maxWait: 60_000, timeout: 60_000 } as const;

/** The backfill statement of the QM-89 migration, verbatim: from `WITH moves` to its semicolon. */
export function visitStartBackfillSql(): string {
  const match = /^WITH moves AS[\s\S]*?;$/m.exec(readFileSync(MIGRATION, "utf8"));
  if (!match) throw new Error("The QM-89 migration has no backfill statement starting with WITH moves");
  return match[0];
}

/**
 * Runs the QM-89 migration's backfill for the queue entries whose id starts with `idPrefix` only,
 * as `prisma migrate deploy` ran it over every entry, so fixtures written with audit history get
 * the call times the migration gives past visits. The database suites run at the same time against
 * one database, so the statement must not touch other suites' rows: a temporary "QueueEntry"
 * holding copies of this suite's rows shadows the shared table (Postgres looks in pg_temp first),
 * the statement runs against it, and only the copies' results are written back.
 *
 * Only entries with QueueEntry audit history are copied (the statement sets a call time on no other
 * entry), and only changed rows are written back, so a suite that seeds thousands of rows without
 * history (the insights suite's busy clinic) doesn't copy and rewrite them all (QM-170).
 */
export async function backfillVisitStarts(db: PrismaClient, idPrefix: string): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`CREATE TEMP TABLE "QueueEntry" (LIKE public."QueueEntry" INCLUDING DEFAULTS) ON COMMIT DROP`);
    const [resolved] = await tx.$queryRaw<Array<{ schema: string }>>`
      SELECT n.nspname AS schema FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.oid = '"QueueEntry"'::regclass
    `;
    // Thrown inside the transaction, so nothing ran against the shared table.
    if (!resolved?.schema.startsWith("pg_temp")) throw new Error(`"QueueEntry" resolved to ${resolved?.schema}, not pg_temp`);
    await tx.$executeRaw`
      INSERT INTO pg_temp."QueueEntry" SELECT q.* FROM public."QueueEntry" q
      WHERE starts_with(q.id, ${idPrefix})
        AND EXISTS (SELECT 1 FROM public."AuditLog" a WHERE a."entityType" = 'QueueEntry' AND a."entityId" = q.id)
    `;
    await tx.$executeRawUnsafe(visitStartBackfillSql());
    await tx.$executeRaw`
      UPDATE public."QueueEntry" p SET "visitStartedAt" = t."visitStartedAt"
      FROM pg_temp."QueueEntry" t
      WHERE p.id = t.id AND p."visitStartedAt" IS DISTINCT FROM t."visitStartedAt"
    `;
  }, BACKFILL_TRANSACTION);
}
