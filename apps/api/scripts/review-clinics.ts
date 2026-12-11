/**
 * QM-81 (ADR-007): the founder's clinic review. The only way a clinic's review status changes:
 * there is no API route for it, and nothing in `src/` imports this file (a guard test checks).
 *
 *   DATABASE_URL=... npm run review-clinics --workspace=@qm/api -- list [--status=PENDING|APPROVED|REJECTED|SUSPENDED|ALL] [--since=YYYY-MM-DD]
 *   DATABASE_URL=... npm run review-clinics --workspace=@qm/api -- approve <orgId> [--apply]
 *   DATABASE_URL=... npm run review-clinics --workspace=@qm/api -- reject  <orgId> --reason=<CODE> [--note="..."] [--apply]
 *   DATABASE_URL=... npm run review-clinics --workspace=@qm/api -- suspend <orgId> --reason=<CODE> [--note="..."] [--apply]
 *   DATABASE_URL=... npm run review-clinics --workspace=@qm/api -- fingerprint   (QM-132: prints only the dev fingerprint)
 *
 * Safety rules:
 * - DATABASE_URL must be given explicitly: no `.env` file is read. Only the founder holds the
 *   production one; agents never run this against production.
 * - Refuses to run under CI (`CI` or `GITHUB_ACTIONS` set), with two exceptions: the dev-only
 *   workflows `.github/workflows/dev-review-clinics.yml` (QM-132) and `.github/workflows/e2e-dev.yml`
 *   (QM-142, which approves and then suspends only the clinic its own run signed up), each from
 *   main (`GITHUB_WORKFLOW_REF`). Under GitHub Actions it runs only
 *   with `REVIEW_TARGET=dev` and a DATABASE_URL whose host and database, as pg resolves them, have the
 *   fingerprint in `REVIEW_DEV_DATABASE_SHA256` (the repository variable DEV_DATABASE_SHA256, which
 *   the owner sets apart from the secret, from `fingerprint`). There the workflow dispatch is the confirmation: `--apply` needs
 *   `--confirm=<orgId>` instead of a typed answer; audit rows say `by: "dev-workflow"` (or
 *   `"e2e-workflow"` from the e2e suite). Actions logs
 *   of this public repository are public, so there it prints no owner-typed text at all: ids,
 *   statuses, reason codes, counts, times and time zones only, and the database host is masked.
 *   `--confirm` and `REVIEW_TARGET` are refused anywhere else.
 * - Prints the database's host and name, never the URL (it holds the password).
 * - `list` only reads. It shows the clinics in a status (PENDING by default), then every location
 *   change in approved clinics since `--since` (7 days by default), from the audit log, so a founder
 *   email the cap dropped loses nothing.
 * - `list` and every decision show each live location's name, address and time zone: that, not the
 *   clinic's name, is what visitors see.
 * - `approve`, `reject` and `suspend` are dry runs unless `--apply` is given,
 *   and then the clinic's id or name must be typed back.
 * - Owner-typed text is printed quoted, with control and invisible format characters escaped.
 * - A change is conditional on the status shown (else nothing changes and it exits non-zero), and
 *   is written in the same transaction as one AuditLog row (`ORG_APPROVED`, `ORG_REJECTED`,
 *   `ORG_SUSPENDED`; no actor; metadata `{by, from, to, reasonCode, scriptVersion}`, no free text).
 * - A suspension first shows how many tickets are active today at the clinic.
 *
 * Reason codes: REVIEW_REASON_CODES in @qm/shared. The note (at most 500 characters) is shown to the
 * owner in the app and kept on the clinic only, never in the audit log.
 */
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import { PrismaPg } from "@prisma/adapter-pg";
import { parse as parseConnectionString } from "pg-connection-string";
import {
  OrganizationReviewStatusSchema,
  REVIEW_NOTE_MAX_LENGTH,
  REVIEW_REASON_CODES,
  ReviewReasonCodeSchema,
  type OrganizationReviewStatus,
  type ReviewReasonCode,
} from "@qm/shared";
import { PrismaClient } from "../generated/prisma/client";
import { LOCATION_CREATED_ACTION, MONITORED_LOCATION_ACTIONS } from "../src/lib/locations/monitoredChanges";
import { getLocationQueueDate } from "../src/lib/queue/date";
import { ACTIVE_QUEUE_STATUSES } from "../src/lib/queue/token";

export const SCRIPT_VERSION = "1";
/** How far back `list` shows location changes by default. */
export const LOCATION_CHANGES_DEFAULT_DAYS = 7;
/** At most this many location changes are shown; narrow `--since` to see the rest. */
const LOCATION_CHANGES_SHOWN = 500;
const AUDIT_BY = "review-clinics";
/** QM-132: the audit `by` of a change made by the dev-only review workflow. */
export const DEV_WORKFLOW_AUDIT_BY = "dev-workflow";
/** QM-142: the audit `by` of a change made by the dev e2e suite to the clinic its run signed up. */
export const E2E_WORKFLOW_AUDIT_BY = "e2e-workflow";

/**
 * QM-142: the workflows that may run the dev path, from main only, and the audit `by` each writes.
 * `GITHUB_WORKFLOW_REF` is `<owner>/<repo>/.github/workflows/<file>@<ref>`. A guard rail against
 * accidents, not a security boundary: any code in the same job could set these variables. What keeps
 * other branches out is the `dev` environment, which gives DEV_DATABASE_URL to main only.
 */
const DEV_PATH_WORKFLOWS: Record<string, string> = {
  "dev-review-clinics.yml": DEV_WORKFLOW_AUDIT_BY,
  "e2e-dev.yml": E2E_WORKFLOW_AUDIT_BY,
};

/** The audit `by` for the workflow in `GITHUB_WORKFLOW_REF`, or null when it may not use the dev path. */
export function devPathAuditBy(workflowRef: string | undefined): string | null {
  const match = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/\.github\/workflows\/([a-z0-9-]+\.yml)@refs\/heads\/main$/.exec(workflowRef ?? "");
  return match ? (DEV_PATH_WORKFLOWS[match[1]!] ?? null) : null;
}

/**
 * Quotes owner-derived text for the terminal; every such value the script prints goes through it.
 * JSON.stringify escapes only U+0000-U+001F, so all other control characters (DEL, and the C1
 * controls U+0080-U+009F, where U+009B is a one-byte CSI some terminals obey), invisible format
 * characters (zero-width spaces, bidi controls) and line separators are escaped here as \uXXXX.
 * The text then can't move the cursor, rewrite or fake a line, or hide what a name really holds.
 */
export function quote(value: unknown): string {
  return JSON.stringify(value ?? null).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (char) => `\\u${char.codePointAt(0)!.toString(16).padStart(4, "0")}`,
  );
}

type Decision = "approve" | "reject" | "suspend";

/** Which status each decision moves to, and from which it may. */
const TRANSITIONS: Record<Decision, { to: OrganizationReviewStatus; from: OrganizationReviewStatus[]; action: string }> = {
  approve: { to: "APPROVED", from: ["PENDING", "REJECTED", "SUSPENDED"], action: "ORG_APPROVED" },
  reject: { to: "REJECTED", from: ["PENDING"], action: "ORG_REJECTED" },
  suspend: { to: "SUSPENDED", from: ["APPROVED"], action: "ORG_SUSPENDED" },
};

export type ScriptIo = {
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Asks a question on the terminal and returns the answer. */
  ask: (question: string) => Promise<string>;
  /** Opens the database; tests pass their own client. */
  connect?: (url: string) => PrismaClient;
};

const USAGE = [
  "Usage:",
  "  review-clinics list [--status=PENDING|APPROVED|REJECTED|SUSPENDED|ALL] [--since=YYYY-MM-DD]",
  `    Also lists approved clinics' location changes since --since (default ${LOCATION_CHANGES_DEFAULT_DAYS} days ago).`,
  "  review-clinics approve <orgId> [--apply]",
  "  review-clinics reject <orgId> --reason=<CODE> [--note=<text>] [--apply]",
  "  review-clinics suspend <orgId> --reason=<CODE> [--note=<text>] [--apply]",
  "  review-clinics fingerprint   (prints only the dev workflow's fingerprint of DATABASE_URL)",
  `Reason codes: ${REVIEW_REASON_CODES.join(", ")}`,
].join("\n");

export type ParsedArgs =
  | { command: "list"; status: OrganizationReviewStatus | "ALL"; since: Date }
  | { command: "fingerprint" }
  | {
      command: Decision;
      orgId: string;
      apply: boolean;
      reasonCode: ReviewReasonCode | null;
      note: string | null;
      /** QM-132: the clinic id given in place of a typed answer; only the dev workflow accepts it. */
      confirm: string | null;
    };

/** Parses the command line; a string is the reason it can't. */
export function parseArgs(argv: string[], now: Date = new Date()): ParsedArgs | string {
  const [command, ...rest] = argv;
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (const arg of rest) {
    const match = /^--([a-z]+)(?:=(.*))?$/s.exec(arg);
    if (match) flags.set(match[1]!, match[2] ?? true);
    else positional.push(arg);
  }
  const known = new Set(
    command === "list" ? ["status", "since"] : command === "fingerprint" ? [] : ["apply", "reason", "note", "confirm"],
  );
  const unknown = [...flags.keys()].find((flag) => !known.has(flag));
  if (unknown) return `Unknown option --${unknown}`;

  if (command === "fingerprint") return positional.length > 0 ? "fingerprint takes no arguments" : { command };

  if (command === "list") {
    if (positional.length > 0) return "list takes no clinic id";
    const sinceFlag = flags.get("since");
    let since = new Date(now.getTime() - LOCATION_CHANGES_DEFAULT_DAYS * 24 * 60 * 60_000);
    if (sinceFlag !== undefined) {
      if (typeof sinceFlag !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(sinceFlag)) return "--since takes a date, YYYY-MM-DD";
      since = new Date(`${sinceFlag}T00:00:00.000Z`);
      if (Number.isNaN(since.getTime())) return "--since takes a date, YYYY-MM-DD";
    }
    const status = flags.get("status") ?? "PENDING";
    if (status === "ALL") return { command, status, since };
    const parsed = OrganizationReviewStatusSchema.safeParse(status);
    return parsed.success ? { command, status: parsed.data, since } : `Unknown status ${String(status)}`;
  }
  if (command !== "approve" && command !== "reject" && command !== "suspend") return "Unknown command";
  if (positional.length !== 1) return `${command} takes exactly one clinic id`;

  const reason = flags.get("reason");
  const note = flags.get("note");
  const apply = flags.get("apply");
  const confirm = flags.get("confirm");
  if (apply !== undefined && apply !== true) return "--apply takes no value";
  if (command === "approve" && (reason !== undefined || note !== undefined)) return "approve takes no --reason or --note";
  let reasonCode: ReviewReasonCode | null = null;
  if (command !== "approve") {
    const parsed = ReviewReasonCodeSchema.safeParse(reason);
    if (!parsed.success) return `${command} needs --reason=<CODE>`;
    reasonCode = parsed.data;
  }
  if (note === true) return "--note needs a value";
  if (confirm === true || confirm === "") return "--confirm needs the clinic's id";
  const noteText = typeof note === "string" ? note.trim() : "";
  if (noteText.length > REVIEW_NOTE_MAX_LENGTH) return `--note is at most ${REVIEW_NOTE_MAX_LENGTH} characters`;
  return {
    command,
    orgId: positional[0]!,
    apply: apply === true,
    reasonCode,
    note: noteText || null,
    confirm: typeof confirm === "string" ? confirm : null,
  };
}

export type Database = {
  host: string;
  name: string;
  /** QM-132: running in the dev-only review workflow (or the e2e suite), against the dev database. */
  devWorkflow: boolean;
  /** The audit `by` of a decision: `review-clinics`, or the dev workflow's (QM-142). */
  auditBy: string;
};

/**
 * QM-132: the only query parameters a dev-workflow URL may carry. None of them changes where pg
 * connects: TLS settings, timeouts, the application name, and Prisma's `schema`. Any other (`host`,
 * `hostaddr`, `port`, `database`, `dbname`, `user`, `service`, `options`, ...) is refused, because pg
 * lets the query override the URL: `postgresql://u:p@<dev host>/db?host=<prod host>` connects to
 * the production host.
 */
const DEV_WORKFLOW_QUERY_PARAMS = new Set(["sslmode", "channel_binding", "sslnegotiation", "connect_timeout", "application_name", "schema"]);

const INVALID_URL = "DATABASE_URL is not a postgresql:// URL with a host and a database name.";

/** The URL's query parameter names, or null when it isn't a postgresql:// URL. */
function queryParams(url: string): string[] | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") return null;
    return [...new Set(parsed.searchParams.keys())];
  } catch {
    return null;
  }
}

/**
 * The host and database pg will connect to for this URL, resolved by the same parser pg uses
 * (pg-connection-string), so a query `?host=` is reflected. A string is the reason it can't be
 * used; it never holds the URL. (The parser reads files named by `sslrootcert` and the like.)
 */
function resolveTarget(url: string): { host: string; name: string } | string {
  if (queryParams(url) === null) return INVALID_URL;
  try {
    const config = parseConnectionString(url);
    if (!config.host || !config.database) return INVALID_URL;
    return { host: config.host, name: config.database };
  } catch {
    return INVALID_URL;
  }
}

/**
 * QM-132: the dev fingerprint of a URL, or the reason the dev workflow would refuse it. The query is
 * checked before pg's parser runs, so a refused parameter never takes effect, not even a file read.
 */
function devFingerprint(url: string): { host: string; name: string; fingerprint: string } | string {
  const params = queryParams(url);
  if (params === null) return INVALID_URL;
  if (params.some((param) => !DEV_WORKFLOW_QUERY_PARAMS.has(param))) {
    return `Refusing: in the dev workflow DATABASE_URL may carry only these query parameters: ${[...DEV_WORKFLOW_QUERY_PARAMS].join(", ")}.`;
  }
  const target = resolveTarget(url);
  if (typeof target === "string") return target;
  return { ...target, fingerprint: databaseFingerprint(target.host, target.name) };
}

/**
 * The database's host and name, or the reason the URL can't be used. Never returns the URL or
 * anything from its user or password part. Host and name are what pg resolves (resolveTarget), and
 * the script connects with that same URL string.
 *
 * Under CI it refuses, except in the dev workflow (QM-132): GitHub Actions, `REVIEW_TARGET=dev`, no
 * query parameter that could move the connection, and the resolved `<host>/<name>` matching
 * `REVIEW_DEV_DATABASE_SHA256`. The name counts too because dev and production may share one Neon
 * project (Production-Deployment.md, dev setup), and then a host. A hash, not the host itself:
 * repository variables are printed unmasked in the public job log, and the hash doesn't show the
 * host. A refusal never names the database it was given.
 */
export function describeDatabase(env: Record<string, string | undefined>): Database | string {
  const underCi = Boolean(env.CI || env.GITHUB_ACTIONS);
  if (env.REVIEW_TARGET !== undefined && env.GITHUB_ACTIONS !== "true") {
    return "REVIEW_TARGET is only for the dev review workflow under GitHub Actions; unset it.";
  }
  const devWorkflow = env.REVIEW_TARGET === "dev";
  if (underCi && !devWorkflow) return "Refusing to run under CI (CI or GITHUB_ACTIONS is set).";

  const url = env.DATABASE_URL?.trim();
  if (!url) return "DATABASE_URL is not set. Give it explicitly for this command; no .env file is read.";
  if (!devWorkflow) {
    const target = resolveTarget(url);
    return typeof target === "string" ? target : { host: target.host, name: target.name, devWorkflow, auditBy: AUDIT_BY };
  }
  const auditBy = devPathAuditBy(env.GITHUB_WORKFLOW_REF);
  if (!auditBy) {
    return "Refusing: REVIEW_TARGET=dev runs only in dev-review-clinics.yml or e2e-dev.yml, from main.";
  }

  const expected = env.REVIEW_DEV_DATABASE_SHA256?.trim().toLowerCase();
  if (!expected || !/^[0-9a-f]{64}$/.test(expected)) {
    return "REVIEW_TARGET=dev needs REVIEW_DEV_DATABASE_SHA256, the dev database's fingerprint (repository variable DEV_DATABASE_SHA256).";
  }
  const dev = devFingerprint(url);
  if (typeof dev === "string") return dev;
  if (dev.fingerprint !== expected) {
    return "Refusing: REVIEW_TARGET=dev, but DATABASE_URL is not the dev database (its fingerprint doesn't match REVIEW_DEV_DATABASE_SHA256).";
  }
  return { host: dev.host, name: dev.name, devWorkflow, auditBy };
}

/**
 * QM-132: the dev fingerprint, which the dev workflow's variable holds: the SHA-256 (hex) of the host
 * lowercased, "/", and the database name, both as pg resolves them from the URL.
 */
export function databaseFingerprint(host: string, name: string): string {
  return createHash("sha256").update(`${host.toLowerCase()}/${name}`).digest("hex");
}

/**
 * QM-132: the dev workflow has no terminal, so the dispatch is the confirmation: `--apply` needs
 * `--confirm` with the same clinic id. Anywhere else the founder types it, so `--confirm` is
 * refused there. Returns the reason, or null when the flags are right.
 */
function checkConfirmation(args: ParsedArgs, database: Database): string | null {
  if (args.command === "list" || args.command === "fingerprint") return null;
  if (!database.devWorkflow) {
    return args.confirm === null ? null : "--confirm is only for the dev review workflow; type the clinic's id or name back instead.";
  }
  if (!args.apply) return args.confirm === null ? null : "--confirm goes with --apply.";
  if (args.confirm !== args.orgId) return "In the dev review workflow, --apply needs --confirm=<the same clinic id>.";
  return null;
}

const defaultConnect = (url: string) => new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

/** Runs the script; returns the exit code. */
export async function main(argv: string[], io: ScriptIo): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    io.err(args);
    io.err(USAGE);
    return 2;
  }
  // QM-132: the owner computes DEV_DATABASE_SHA256 from their DEV_DATABASE_URL. Prints only the hash;
  // never connects.
  if (args.command === "fingerprint") {
    const url = io.env.DATABASE_URL?.trim();
    const dev = url ? devFingerprint(url) : "DATABASE_URL is not set.";
    if (typeof dev === "string") {
      io.err(dev);
      return 2;
    }
    io.out(dev.fingerprint);
    return 0;
  }
  const database = describeDatabase(io.env);
  if (typeof database === "string") {
    io.err(database);
    return 2;
  }
  const confirmation = checkConfirmation(args, database);
  if (confirmation) {
    io.err(confirmation);
    return 2;
  }
  // The dev workflow's log is public: neither host nor name is printed there, and GitHub masks the
  // host from here on in case anything else would (the ::add-mask:: command itself isn't shown).
  if (database.devWorkflow) {
    io.out(`::add-mask::${database.host}`);
    io.out("Database: the dev database (fingerprint matched)");
  } else {
    io.out(`Database: host=${database.host} name=${database.name}`);
  }

  // The same string describeDatabase resolved: pg parses it with the same parser.
  const db = (io.connect ?? defaultConnect)(io.env.DATABASE_URL!.trim());
  try {
    if (args.command !== "list") return await decide(db, args, database, io);
    const code = await list(db, args.status, database, io);
    await listLocationChanges(db, args.since, database, io);
    return code;
  } finally {
    await db.$disconnect();
  }
}

async function list(db: PrismaClient, status: OrganizationReviewStatus | "ALL", database: Database, io: ScriptIo): Promise<number> {
  const orgs = await db.organization.findMany({
    where: { deletedAt: null, ...(status === "ALL" ? {} : { reviewStatus: status }) },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      reviewStatus: true,
      reviewReasonCode: true,
      reviewedAt: true,
      createdAt: true,
      _count: { select: { locations: { where: { deletedAt: null } } } },
      members: { select: { category: true, user: { select: { email: true } } } },
    },
  });
  io.out(`${orgs.length} clinic(s) ${status === "ALL" ? "in all states" : status}:`);
  const locations = await liveLocations(db, orgs.map((org) => org.id));
  for (const org of orgs) {
    const owners = org.members.map((m) => m.user.email).join(", ") || "-";
    const status = org.reviewStatus + (org.reviewReasonCode ? `(${quote(org.reviewReasonCode)})` : "");
    // QM-132: the dev workflow's log is public, so no owner-typed text: ids, codes, counts, times.
    const fields = database.devWorkflow
      ? [org.id, status, org.createdAt.toISOString(), `reviewedAt=${org.reviewedAt?.toISOString() ?? "-"}`, `locations=${org._count.locations}`]
      : [
          org.id,
          status,
          org.createdAt.toISOString(),
          quote(org.name),
          `category=${quote(org.members[0]?.category ?? "")}`,
          `locations=${org._count.locations}`,
          `owner=${quote(owners)}`,
        ];
    io.out(fields.join("  "));
    printLocations(locations.get(org.id) ?? [], database, io);
  }
  return 0;
}

type LiveLocation = { id: string; name: string; address: string | null; timezone: string };

/**
 * Code review of QM-81: visitors see a clinic's locations (name, address, time zone), never its
 * name, and a location added while the clinic is pending sends no email. So the founder sees every
 * live location in `list` and before a decision.
 */
async function liveLocations(db: PrismaClient, organizationIds: string[]): Promise<Map<string, LiveLocation[]>> {
  const rows = await db.serviceLocation.findMany({
    where: { organizationId: { in: organizationIds }, deletedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, name: true, address: true, timezone: true, organizationId: true },
  });
  const byOrganization = new Map<string, LiveLocation[]>();
  for (const { organizationId, ...location } of rows) {
    byOrganization.set(organizationId, [...(byOrganization.get(organizationId) ?? []), location]);
  }
  return byOrganization;
}

function printLocations(locations: LiveLocation[], database: Database, io: ScriptIo): void {
  for (const location of locations) {
    // QM-132: no name or address in the dev workflow's public log.
    io.out(
      database.devWorkflow
        ? `    location=${location.id} timezone=${quote(location.timezone)}`
        : `    location=${location.id} name=${quote(location.name)} address=${quote(location.address)} timezone=${quote(location.timezone)}`,
    );
  }
}

/**
 * Security review of QM-81: the founder email about an approved clinic's location changes can be
 * dropped by its cap, so `list` also shows every such change from the audit log (new locations,
 * and changes to the name, address or time zone) for clinics that are approved now.
 */
async function listLocationChanges(db: PrismaClient, since: Date, database: Database, io: ScriptIo): Promise<void> {
  const rows = await db.auditLog.findMany({
    where: { entityType: "ServiceLocation", action: { in: MONITORED_LOCATION_ACTIONS }, createdAt: { gte: since } },
    orderBy: { createdAt: "asc" },
    take: LOCATION_CHANGES_SHOWN + 1,
    select: { action: true, entityId: true, metadata: true, createdAt: true },
  });
  const organizationOf = (metadata: unknown) => {
    const value = (metadata as { organizationId?: unknown } | null)?.organizationId;
    return typeof value === "string" ? value : null;
  };
  const ids = [...new Set(rows.map((row) => organizationOf(row.metadata)).filter((id): id is string => id !== null))];
  const approved = new Map(
    (
      await db.organization.findMany({
        where: { id: { in: ids }, reviewStatus: "APPROVED", deletedAt: null },
        select: { id: true, name: true },
      })
    ).map((org) => [org.id, org.name]),
  );
  const shown = rows.slice(0, LOCATION_CHANGES_SHOWN).filter((row) => approved.has(organizationOf(row.metadata) ?? ""));

  io.out("");
  io.out(`Location changes in approved clinics since ${since.toISOString().slice(0, 10)}: ${shown.length}`);
  for (const row of shown) {
    const orgId = organizationOf(row.metadata)!;
    // QM-132: in the dev workflow's public log, only which location changed what, and when (the
    // action names the field: LOCATION_RENAMED, LOCATION_ADDRESS_CHANGED, ...); no values or names.
    if (database.devWorkflow) {
      io.out([row.createdAt.toISOString(), row.action, `location=${row.entityId}`, `clinic=${orgId}`].join("  "));
      continue;
    }
    const metadata = row.metadata as Record<string, unknown>;
    // Quoted, so what owners typed can't move the terminal's cursor, fake a line or hide characters.
    const detail =
      row.action === LOCATION_CREATED_ACTION
        ? `new: name=${quote(metadata.name)} address=${quote(metadata.address)} timezone=${quote(metadata.timezone)}`
        : `${quote(metadata.field)}: ${quote(metadata.from)} -> ${quote(metadata.to)}`;
    io.out(
      [row.createdAt.toISOString(), row.action, `location=${row.entityId}`, `clinic=${orgId} ${quote(approved.get(orgId))}`, detail].join("  "),
    );
  }
  if (rows.length > LOCATION_CHANGES_SHOWN) io.out(`More than ${LOCATION_CHANGES_SHOWN} changes; use a later --since to see the rest.`);
}

/** Tickets waiting, notified or being served today, across the clinic's locations. */
async function activeTicketsToday(db: PrismaClient, organizationId: string): Promise<number> {
  const locations = await db.serviceLocation.findMany({
    where: { organizationId, deletedAt: null },
    select: { id: true, timezone: true },
  });
  let total = 0;
  for (const location of locations) {
    total += await db.queueEntry.count({
      where: { locationId: location.id, queueDate: getLocationQueueDate(location.timezone), status: { in: ACTIVE_QUEUE_STATUSES } },
    });
  }
  return total;
}

async function decide(
  db: PrismaClient,
  args: Extract<ParsedArgs, { orgId: string }>,
  database: Database,
  io: ScriptIo,
): Promise<number> {
  const transition = TRANSITIONS[args.command];
  const org = await db.organization.findFirst({
    where: { id: args.orgId, deletedAt: null },
    select: { id: true, name: true, reviewStatus: true },
  });
  if (!org) {
    io.err(`No clinic with id ${args.orgId}.`);
    return 1;
  }
  // QM-142: the e2e suite only reviews the clinic its own run signed up, which it names "E2E ...".
  // A guard rail against a wrong id, not a boundary: anyone can sign up a clinic with that name.
  if (database.auditBy === E2E_WORKFLOW_AUDIT_BY && !org.name.startsWith("E2E ")) {
    io.err("Refusing: the e2e workflow reviews only its own E2E clinics. Nothing changed.");
    return 2;
  }
  const from = org.reviewStatus;
  if (!transition.from.includes(from)) {
    io.err(`Can't ${args.command} a clinic that is ${from} (allowed from ${transition.from.join(", ")}). Nothing changed.`);
    return 1;
  }

  io.out(database.devWorkflow ? `Clinic: ${org.id}` : `Clinic: ${org.id} ${quote(org.name)}`);
  const locations = (await liveLocations(db, [org.id])).get(org.id) ?? [];
  io.out(`Locations visitors ${transition.to === "APPROVED" ? "will see once it is approved" : "see now"}: ${locations.length}`);
  printLocations(locations, database, io);
  io.out(`Change: ${from} -> ${transition.to}${args.reasonCode ? `, reason ${args.reasonCode}` : ""}${args.note ? ", with a note to the owner" : ""}`);
  if (args.command === "suspend") {
    // QM-136: what ADR-007 hides is the clinic's listing, GET /locations/:id, the visitor join, the
    // visitor stream and the alert dispatchers. A holder's own ticket stays readable and served.
    io.out(`Active tickets today: ${await activeTicketsToday(db, org.id)}`);
    io.out(
      "New visitors can't find or join it. People holding these tickets keep them, their place in line and the location's name, and are still served, but get no live updates or turn alerts. Staff keep working.",
    );
  }
  if (!args.apply) {
    io.out("Dry run: nothing changed. Add --apply to make the change.");
    return 0;
  }

  // The id is accepted too: a name can hold characters nobody can type (zero-width, look-alikes),
  // which would otherwise block an urgent suspension.
  // The database again, right at the prompt, so the founder can't confirm against the wrong one:
  // its host and name only, never the URL (it holds the password).
  // QM-132: in the dev workflow the dispatch confirmed it (--confirm, checked equal to the id).
  const typed = database.devWorkflow
    ? (args.confirm ?? "")
    : (
        await io.ask(
          `${transition.to} ${org.id} in database host=${database.host} name=${database.name}. Type the clinic's id or name to confirm: `,
        )
      ).trim();
  if (typed !== org.id && typed !== org.name.trim()) {
    io.err("That isn't the clinic's id or name. Nothing changed.");
    return 1;
  }

  const reviewedAt = new Date();
  const changed = await db.$transaction(async (tx) => {
    // Only from the status shown above: if it changed meanwhile, nothing is written.
    const updated = await tx.organization.updateMany({
      where: { id: org.id, reviewStatus: from, deletedAt: null },
      data: {
        reviewStatus: transition.to,
        reviewedAt,
        reviewReasonCode: args.reasonCode,
        reviewNote: args.note,
      },
    });
    if (updated.count !== 1) return false;
    await tx.auditLog.create({
      data: {
        actorId: null,
        action: transition.action,
        entityType: "Organization",
        entityId: org.id,
        metadata: { by: database.auditBy, from, to: transition.to, reasonCode: args.reasonCode, scriptVersion: SCRIPT_VERSION },
      },
    });
    return true;
  });
  if (!changed) {
    io.err(`The clinic is no longer ${from}; it changed while this ran. Nothing changed; list it again.`);
    return 1;
  }
  io.out(`Done: ${org.id} is ${transition.to}.`);
  return 0;
}

async function runFromTerminal(): Promise<void> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.exitCode = await main(process.argv.slice(2), {
      env: process.env,
      out: (line) => console.log(line),
      err: (line) => console.error(line),
      ask: (question) => terminal.question(question),
    });
  } catch (err) {
    // The error's name only: a connection error's message can echo connection details.
    console.error(`Failed: ${err instanceof Error ? err.name : "error"}`);
    process.exitCode = 1;
  } finally {
    terminal.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runFromTerminal();
}
