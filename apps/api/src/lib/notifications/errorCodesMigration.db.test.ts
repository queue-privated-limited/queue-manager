import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NotificationErrorCodeSchema } from "@qm/shared";
import { PrismaClient } from "../../../generated/prisma/client";
import { getLocationQueueDate } from "@/lib/queue/date";
import { testDatabaseUrl } from "@/test/testDatabase";
import { toNotificationErrorCode } from "./errorCodes";

/**
 * QM-159 against a real Postgres: the data migration rewrites `NotificationLog.errorMessage` values
 * written before QM-151 (raw provider or exception text, `TWILIO_HTTP_<status>`, `PUSH_HTTP_<status>`)
 * to the fixed codes, the same way the API maps them on read, and leaves codes and NULLs alone.
 * Running it again changes nothing. QM-169's second, identical migration (for rows the API from before
 * QM-151 wrote between the migration and the deploy of the release carrying both) is checked the
 * same way, over its own rows, and must run the same SQL as the first.
 *
 * The database suites run at the same time against one database, so the migration must not touch
 * other suites' rows: inside one transaction a temporary "NotificationLog" holding copies of this
 * suite's rows shadows the shared table (Postgres looks in pg_temp first), the migration file runs
 * unchanged against it, as one simple-protocol query like `prisma migrate deploy` sends it, and only
 * the copies' results are written back. That run wraps the file in an explicit BEGIN, so it doesn't
 * prove that `SET LOCAL` takes effect in the implicit transaction `prisma migrate deploy` runs the
 * file in; it checks the rewrite, not the lock timeout.
 * Runs only when TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const MIGRATIONS = join(__dirname, "../../../prisma/migrations");
const FIRST = "20261212100000_rewrite_notification_error_codes";
const SECOND = "20261212110000_rewrite_notification_error_codes_again";
const migrationSql = (name: string) => readFileSync(join(MIGRATIONS, name, "migration.sql"), "utf8");
/** A migration's statements, without comment or blank lines. */
const statements = (sql: string) =>
  sql
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.trimStart().startsWith("--"))
    .join("\n");

/** Each row's value before the migration, and the value it must hold after it. */
const ROWS: Array<[name: string, before: string | null, after: string | null]> = [
  ["raw", "connect ECONNREFUSED https://acct:hunter2@push-internal.example.net/v1/send", "SEND_FAILED"],
  ["twilio429", "TWILIO_HTTP_429", "PROVIDER_REJECTED"],
  ["push400", "PUSH_HTTP_400", "PROVIDER_REJECTED"],
  ["push503", "PUSH_HTTP_503", "PROVIDER_UNAVAILABLE"],
  ["twilio302", "TWILIO_HTTP_302", "PROVIDER_UNAVAILABLE"],
  ["trailingNewline", "TWILIO_HTTP_429\n", "SEND_FAILED"],
  ["leadingLine", "x\nTWILIO_HTTP_429", "SEND_FAILED"],
  ["arabicIndicDigits", "PUSH_HTTP_٤٢٩", "SEND_FAILED"],
  ["fourDigits", "PUSH_HTTP_4290", "SEND_FAILED"],
  ["lowercase", "twilio_http_429", "SEND_FAILED"],
  ["otherProvider", "SMTP_HTTP_429", "SEND_FAILED"],
  ["empty", "", "SEND_FAILED"],
  ["code", "PROVIDER_TIMEOUT", "PROVIDER_TIMEOUT"],
  ["notConfigured", "SMS_PROVIDER_NOT_CONFIGURED", "SMS_PROVIDER_NOT_CONFIGURED"],
  ["sent", null, null],
];

/** Runs a migration file, as written, over one run's rows only (see above); the rows it updated. */
async function applyMigration(migration: string, run: string): Promise<number> {
  const sql = migrationSql(migration);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(`CREATE TEMP TABLE "NotificationLog" (LIKE public."NotificationLog" INCLUDING DEFAULTS) ON COMMIT DROP`);
    const resolved = await client.query<{ schema: string }>(
      `SELECT n.nspname AS schema FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.oid = '"NotificationLog"'::regclass`,
    );
    // Thrown inside the transaction, so nothing ran against the shared table.
    const schema = resolved.rows[0]?.schema;
    if (!schema?.startsWith("pg_temp")) throw new Error(`"NotificationLog" resolved to ${schema}, not pg_temp`);
    await client.query(
      `INSERT INTO pg_temp."NotificationLog" SELECT * FROM public."NotificationLog" WHERE starts_with("queueEntryId", $1)`,
      [run],
    );
    // A file of several statements answers one result per statement; the UPDATE is the last.
    const results: unknown = await client.query(sql);
    const update = (Array.isArray(results) ? results.at(-1) : results) as { command: string; rowCount: number | null };
    if (update.command !== "UPDATE") throw new Error(`The migration's last statement is ${update.command}, not UPDATE`);
    await client.query(
      `UPDATE public."NotificationLog" p SET "errorMessage" = t."errorMessage"
       FROM pg_temp."NotificationLog" t WHERE p.id = t.id`,
    );
    await client.query("COMMIT");
    return update.rowCount ?? 0;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

it("runs the same SQL in QM-169's migration as in QM-159's, lock timeout included", () => {
  expect(statements(migrationSql(SECOND))).toBe(statements(migrationSql(FIRST)));
  expect(statements(migrationSql(SECOND))).toContain("SET LOCAL lock_timeout = '5s';");
});

describe.skipIf(!url).each([
  { ticket: "QM-159", migration: FIRST },
  { ticket: "QM-169", migration: SECOND },
])("the $ticket migration rewrites old notification errors to the fixed codes", ({ ticket, migration }) => {
  const run = `${ticket.replace("-", "").toLowerCase()}${Date.now().toString(36)}`;
  const id = (name: string) => `${run}_${name}`;
  let db: PrismaClient;

  async function stored(): Promise<Record<string, string | null>> {
    const rows = await db.notificationLog.findMany({ where: { queueEntryId: id("entry") } });
    return Object.fromEntries(rows.map((r) => [r.id.slice(run.length + 1), r.errorMessage]));
  }

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: `${ticket} Clinic`, slug: id("org"), reviewStatus: "APPROVED" } });
    await db.serviceLocation.create({
      data: { id: id("loc"), organizationId: id("org"), name: `${ticket} OPD`, timezone: "Asia/Kolkata", notifyThreshold: 0 },
    });
    await db.queueEntry.create({
      data: {
        id: id("entry"),
        locationId: id("loc"),
        patientName: "Walk-in",
        phoneNumber: "+919811111111",
        tokenNumber: 1,
        queueDate: getLocationQueueDate("Asia/Kolkata"),
        entryType: "WALK_IN",
      },
    });
    await db.notificationLog.createMany({
      data: ROWS.map(([name, before]) => ({
        id: id(name),
        queueEntryId: id("entry"),
        channel: "SMS" as const,
        status: before === null ? ("SENT" as const) : ("FAILED" as const),
        errorMessage: before,
      })),
    });
  });

  afterAll(async () => {
    if (!db) return;
    await db.notificationLog.deleteMany({ where: { queueEntryId: { startsWith: run } } });
    await db.queueEntry.deleteMany({ where: { id: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  it("stores only fixed codes or NULL, as the API maps each value on read", async () => {
    expect(await applyMigration(migration, run)).toBe(ROWS.filter(([, before, after]) => before !== after).length);
    const after = await stored();
    expect(after).toEqual(Object.fromEntries(ROWS.map(([name, , code]) => [name, code])));
    for (const [name, before] of ROWS) {
      if (before === null) continue;
      expect(NotificationErrorCodeSchema.safeParse(after[name]).success).toBe(true);
      // The migration and the read-side mapping (QM-151) must agree on every value.
      expect(after[name]).toBe(toNotificationErrorCode(before));
    }
  });

  it("changes nothing when run again", async () => {
    const before = await stored();
    expect(await applyMigration(migration, run)).toBe(0);
    expect(await stored()).toEqual(before);
  });
});
