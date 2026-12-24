import * as Sentry from "@sentry/nextjs";
import type { Prisma, PrismaClient } from "../../../generated/prisma/client";
import { eraseOldWalkInDetails } from "../queue/walkInRetention";
import { thrownErrorCode, thrownErrorFacts } from "./errorCodes";
import {
  CAP_WINDOW_MS,
  lockCapKey,
  PROVIDER_NOT_REACHED_CODES,
  readCapEnv,
  RECIPIENT_HASH_RETENTION_MS,
  recipientHash,
  reportBudgetSpent,
  shouldSweepNow,
} from "./sendCaps";
import { sweepRecipientHashes } from "./textAlertGuard";
import type { PhoneVerifyProvider } from "./verifyProvider";

/**
 * The phone verification ledger (QM-214, ADR-008 decisions 2 and 5): one `PhoneVerification` row
 * per start is both the pending verification a check binds to and the OTP send ledger the durable
 * caps count. It reuses QM-213's machinery (`sendCaps.ts`: the advisory locks in `CAP_LOCK_ORDER`,
 * the keyed recipient hash, the counting rule, the env parser, the budget report, the sweep
 * throttle) in its own `otp:` lock namespace, so OTP sends and text alerts never share a budget.
 *
 * Every transaction here locks the `User` row first (the "account first" rule of
 * `lib/queue/locks.ts`), then the `otp:` keys in CAP_LOCK_ORDER: global, account, phone.
 *
 * QM-215's desk codes for walk-ins (`walkInPhoneCode.ts`, purpose WALK_IN) are rows of the same
 * ledger, bound to a ticket instead of an account. What both flows do to a row is here once, taking
 * the row's `StartOwner`: `recordStart`, `countCheck`, `findOpenVerification`, `closeVerified` and the
 * after-response send. So the per-phone and global caps count both.
 *
 * Caps, counted from committed rows, so they survive a restart:
 * - the caller's own limits, answered 429 with the wait in seconds and counting every row, SUPPRESSED
 *   included: a 60 s resend cooldown, 3 starts an hour and 5 a day per account, 10 checks an hour;
 * - limits shared with others, answered 202 like a send with a SUPPRESSED row, counted by QM-213's
 *   rule: 5 a day per phone across accounts and 200 a day globally. A 429 for them would tell a
 *   caller that some other account is verifying that phone, or that the service is near its budget.
 *
 * Accepted residual risks (ADR-008): a stranger can spend a victim's 5 daily starts (1); hashes
 * outlive account deletion by up to 48 hours (2); rotating JWT_SECRET resets the per-phone caps
 * (3); the hourly check cap counts by row age, so it can refuse slightly early (7); anyone can spend
 * the global budget, which is reported to Sentry (9); a PATCH or deletion landing while Verify sends
 * lets that one code still reach the dropped phone, though it can verify nothing (10).
 */

/** Verify's settings, mirrored: a code lives 10 minutes and allows 5 checks. */
export const PHONE_VERIFICATION_TTL_MS = 10 * 60_000;
export const MAX_CHECKS_PER_VERIFICATION = 5;
/** The resend cooldown: the newest start must be at least this old. */
export const RESEND_COOLDOWN_MS = 60_000;
/**
 * Every 200 and 400 answer of check is held this long from the request, after the commit, so a
 * suppressed row's answer (no Verify call) isn't faster than one Verify had to check. A Verify
 * answer slower than this still differs (accepted residual risk 8).
 */
export const PHONE_CHECK_MIN_RESPONSE_MS = 1500;

const HOUR_MS = 60 * 60_000;
/**
 * The hourly check cap sums `checkCount` over the account's rows created in the last 70 minutes:
 * a check can only target a row younger than 10 minutes, so every check of the last hour counts.
 */
const CHECK_WINDOW_MS = HOUR_MS + PHONE_VERIFICATION_TTL_MS;

export interface OtpCaps {
  accountHour: number;
  accountDay: number;
  phoneDay: number;
  globalDay: number;
  checksHour: number;
  /** Desk codes for walk-ins (QM-215), per organization in 24 hours. */
  deskOrganizationDay: number;
}

/** QM-213's naming (`TEXT_ALERT_CAP_*`): unset or empty uses the default; not a whole number is 0. */
const OTP_CAP_ENV: Record<keyof OtpCaps, [name: string, fallback: number]> = {
  accountHour: ["OTP_CAP_ACCOUNT_HOUR", 3],
  accountDay: ["OTP_CAP_ACCOUNT_DAY", 5],
  phoneDay: ["OTP_CAP_PHONE_DAY", 5],
  globalDay: ["OTP_CAP_GLOBAL_DAY", 200],
  checksHour: ["OTP_CAP_CHECKS_HOUR", 10],
  deskOrganizationDay: ["OTP_CAP_DESK_ORGANIZATION_DAY", 50],
};

export function otpCaps(env: Record<string, string | undefined> = process.env): OtpCaps {
  const read = ([name, fallback]: [string, number]) => readCapEnv(env, name, fallback);
  return {
    accountHour: read(OTP_CAP_ENV.accountHour),
    accountDay: read(OTP_CAP_ENV.accountDay),
    phoneDay: read(OTP_CAP_ENV.phoneDay),
    globalDay: read(OTP_CAP_ENV.globalDay),
    checksHour: read(OTP_CAP_ENV.checksHour),
    deskOrganizationDay: read(OTP_CAP_ENV.deskOrganizationDay),
  };
}

export const PHONE_VERIFIED_ACTION = "PHONE_VERIFIED";

type Tx = Prisma.TransactionClient;

/** This ledger's lock keys, in the `otp:` namespace (`lockCapKey`; text alerts use `text-alert:`). */
export const lockOtp = (tx: Tx, key: string) => lockCapKey(tx, `otp:${key}`);

/** Locks the account's row; false when it is gone or deleted. Always the first lock taken. */
async function lockAccount(tx: Tx, userId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ deletedAt: Date | null }>>`
    SELECT "deletedAt" FROM "User" WHERE id = ${userId} FOR UPDATE`;
  return rows.length === 1 && rows[0]!.deletedAt === null;
}

/** Rows that count toward the shared caps (`sendCaps.ts`'s rule): reserved, sent, or failed after reaching Verify. */
const COUNTED_SENDS: Prisma.PhoneVerificationWhereInput = {
  OR: [
    { sendStatus: { in: ["RESERVED", "SENT"] } },
    { sendStatus: "FAILED", errorCode: null },
    { sendStatus: "FAILED", errorCode: { notIn: [...PROVIDER_NOT_REACHED_CODES] } },
  ],
};

/** An open row: neither consumed nor superseded. Expiry is checked against the clock separately. */
const OPEN: Prisma.PhoneVerificationWhereInput = { consumedAt: null, supersededAt: null };

/** What closing a row clears: the phone and Verify's id (which Twilio can look up). */
const CLOSED_DATA = { phone: null, verificationSid: null } as const;

/** Seconds until `at`, at least 1. */
export const secondsUntil = (at: number, now: Date) => Math.max(1, Math.ceil((at - now.getTime()) / 1000));

/** Whom a start's row belongs to: an account, or one walk-in ticket and its organization (QM-215). */
export type StartOwner =
  | { purpose: "ACCOUNT"; userId: string }
  | { purpose: "WALK_IN"; queueEntryId: string; organizationId: string };

/** What finds an owner's rows; a ticket's need no organization. */
type RowsOwner = { purpose: "ACCOUNT"; userId: string } | { purpose: "WALK_IN"; queueEntryId: string };

/** The owner's rows: the account's, or the ticket's. */
const rowsOf = (owner: RowsOwner): Prisma.PhoneVerificationWhereInput =>
  owner.purpose === "ACCOUNT"
    ? { purpose: "ACCOUNT", userId: owner.userId }
    : { purpose: "WALK_IN", queueEntryId: owner.queueEntryId };

/** Closes the owner's open rows, so no code already sent can be used. The caller holds the owner's row lock. */
export async function closeOpenVerifications(tx: Tx, owner: RowsOwner, now: Date): Promise<void> {
  await tx.phoneVerification.updateMany({
    where: { ...rowsOf(owner), ...OPEN },
    data: { supersededAt: now, ...CLOSED_DATA },
  });
}

/** A recorded start: RESERVED to be sent after the response, or SUPPRESSED by a shared cap. */
export type RecordedStart =
  | { kind: "SUPPRESSED"; reason: "PHONE_CAP" | "GLOBAL_CAP" }
  | { kind: "RESERVED"; verificationId: string };

export type StartOutcome =
  | { kind: "NO_ACCOUNT" }
  | { kind: "RATE_LIMITED"; retryAfterSeconds: number }
  | RecordedStart;

/**
 * Records a start its owner's own limits allow: counts the caps shared by every owner, supersedes the
 * owner's older open rows, and inserts the new one. The caller holds the owner's row lock and the
 * `otp:` global and phone locks.
 */
export async function recordStart(
  tx: Tx,
  owner: StartOwner,
  phone: string,
  phoneHash: string,
  caps: OtpCaps,
  now: Date,
): Promise<RecordedStart> {
  const since = { gte: new Date(now.getTime() - CAP_WINDOW_MS) };
  const counted = (where: Prisma.PhoneVerificationWhereInput) =>
    tx.phoneVerification.count({ where: { AND: [COUNTED_SENDS, where] } });
  // Both counts always run, so a suppressed start does the same work as a reserved one.
  const phoneCount = await counted({ phoneHash, createdAt: since });
  const globalCount = await counted({ createdAt: since });
  const suppressed: "PHONE_CAP" | "GLOBAL_CAP" | null =
    phoneCount >= caps.phoneDay ? "PHONE_CAP" : globalCount >= caps.globalDay ? "GLOBAL_CAP" : null;

  await closeOpenVerifications(tx, owner, now);
  const row = await tx.phoneVerification.create({
    data: {
      ...owner,
      // A suppressed row counts by its hash only and never holds the phone.
      phone: suppressed ? null : phone,
      phoneHash,
      sendStatus: suppressed ? "SUPPRESSED" : "RESERVED",
      errorCode: suppressed,
      expiresAt: new Date(now.getTime() + PHONE_VERIFICATION_TTL_MS),
      createdAt: now,
    },
    select: { id: true },
  });
  return suppressed ? { kind: "SUPPRESSED", reason: suppressed } : { kind: "RESERVED", verificationId: row.id };
}

/**
 * A start, in one transaction (ADR-008 decision 5): the caller's own limits (429), then the shared
 * caps (a SUPPRESSED row), else a RESERVED row. Either new row supersedes the account's older open
 * ones, so at most one is open. Verify is called only after this commits and the response has gone
 * (`sendReservedVerification`), so a suppressed start answers no faster than a sent one.
 */
export async function reservePhoneVerification(
  prisma: PrismaClient,
  userId: string,
  phone: string,
  now: Date = new Date(),
): Promise<StartOutcome> {
  const caps = otpCaps();
  const phoneHash = recipientHash(phone);
  const outcome = await prisma.$transaction(
    async (tx): Promise<StartOutcome> => {
      if (!(await lockAccount(tx, userId))) return { kind: "NO_ACCOUNT" };
      // CAP_LOCK_ORDER: global, (organization: desk codes only), account, recipient.
      await lockOtp(tx, "global");
      await lockOtp(tx, `account:${userId}`);
      await lockOtp(tx, `phone:${phoneHash}`);

      const retryAfterSeconds = await accountStartLimit(tx, userId, caps, now);
      if (retryAfterSeconds !== null) return { kind: "RATE_LIMITED", retryAfterSeconds };

      return recordStart(tx, { purpose: "ACCOUNT", userId }, phone, phoneHash, caps, now);
    },
    // Starts queue on the global lock, like text-alert reservations: wait rather than time out.
    { maxWait: 10_000, timeout: 15_000 },
  );
  // Fixed facts only: no phone, account or row. Once per process per day.
  if (outcome.kind === "SUPPRESSED" && outcome.reason === "GLOBAL_CAP") reportBudgetSpent("otp", { purpose: "ACCOUNT" });
  return outcome;
}

/**
 * The account's own start limits, counting every row (SUPPRESSED included): the seconds until a
 * start is allowed again, or null when it is allowed now. Computed from the account's rows only,
 * never the phone's, so the 429 is the same whatever number was asked for.
 */
async function accountStartLimit(tx: Tx, userId: string, caps: OtpCaps, now: Date): Promise<number | null> {
  const recent = await tx.phoneVerification.findMany({
    where: { userId, purpose: "ACCOUNT", createdAt: { gte: new Date(now.getTime() - CAP_WINDOW_MS) } },
    select: { createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  const waits: number[] = [];
  const newest = recent[0];
  if (newest && now.getTime() - newest.createdAt.getTime() < RESEND_COOLDOWN_MS) {
    waits.push(newest.createdAt.getTime() + RESEND_COOLDOWN_MS);
  }
  const inHour = recent.filter((row) => row.createdAt.getTime() > now.getTime() - HOUR_MS);
  // The cap-th newest row must age out of the window before another start fits under the cap.
  const freedBy = (rows: typeof recent, cap: number, windowMs: number) =>
    rows.length >= cap ? (rows[cap - 1]?.createdAt.getTime() ?? now.getTime()) + windowMs : null;
  const hourly = freedBy(inHour, caps.accountHour, HOUR_MS);
  if (hourly !== null) waits.push(hourly);
  const daily = freedBy(recent, caps.accountDay, CAP_WINDOW_MS);
  if (daily !== null) waits.push(daily);
  return waits.length > 0 ? secondsUntil(Math.max(...waits), now) : null;
}

/** Where a start's outcome may still be written: open, RESERVED, its account or ticket still there. */
const STILL_RESERVED: Prisma.PhoneVerificationWhereInput = {
  sendStatus: "RESERVED",
  ...OPEN,
  OR: [
    { purpose: "ACCOUNT", userId: { not: null } },
    { purpose: "WALK_IN", queueEntryId: { not: null } },
  ],
};

/**
 * The start's after-response step: asks Verify to send the code for a RESERVED row. It is
 * conditional (ADR-008 decision 3): a PATCH or an account deletion can close the row between the
 * start's commit and here, so Verify is called only for a row still RESERVED, open and with its
 * account (or its ticket, QM-215); and the outcome is written only to such a row, so a row closed while Verify was answering
 * never stores a verification id (residual risk 10: that one code may still arrive). A failure is
 * written as FAILED with a fixed code and the phone nulled, and a throw is reported as fixed facts.
 */
export async function sendReservedVerification(
  prisma: PrismaClient,
  verificationId: string,
  provider: PhoneVerifyProvider,
): Promise<void> {
  const row = await prisma.phoneVerification.findFirst({
    where: { id: verificationId, ...STILL_RESERVED },
    select: { phone: true },
  });
  if (!row?.phone) return;

  let result: Awaited<ReturnType<PhoneVerifyProvider["start"]>>;
  let thrown = false;
  try {
    result = await provider.start(row.phone);
  } catch (err) {
    thrown = true;
    const facts = thrownErrorFacts(err);
    const code = thrownErrorCode(err);
    console.error(`[phone-verify] start failed ${JSON.stringify({ phoneVerificationId: verificationId, code, ...facts })}`);
    Sentry.captureMessage("Phone verification send failed", {
      level: "error",
      tags: { phone_verification_id: verificationId, code, error_name: facts.errorName, ...(facts.systemCode ? { system_code: facts.systemCode } : {}) },
      fingerprint: ["phone-verify-send", facts.errorName],
    });
    result = { ok: false, errorCode: code };
  }
  if (!result.ok && !thrown) {
    // Verify refused the start (a 4xx such as a key without Verify permission, or a 5xx): without a
    // report every code would quietly fail. Fixed facts only: the row's id and our code.
    console.error(`[phone-verify] start refused ${JSON.stringify({ phoneVerificationId: verificationId, code: result.errorCode })}`);
    Sentry.captureMessage("Phone verification send failed", {
      level: "error",
      tags: { phone_verification_id: verificationId, code: result.errorCode },
      fingerprint: ["phone-verify-send", result.errorCode],
    });
  }

  await prisma.phoneVerification.updateMany({
    where: { id: verificationId, ...STILL_RESERVED },
    data: result.ok
      ? { sendStatus: "SENT", verificationSid: result.verificationSid }
      : { sendStatus: "FAILED", errorCode: result.errorCode, ...CLOSED_DATA },
  });
}

export type CheckOutcome =
  | { kind: "NO_ACCOUNT" }
  | { kind: "RATE_LIMITED"; retryAfterSeconds: number }
  | { kind: "INCORRECT" }
  | { kind: "EXPIRED" }
  | { kind: "UNAVAILABLE" }
  | { kind: "VERIFIED" };

/** A check counted on the owner's newest row: its answer, or what to ask Verify. */
export type CountedCheck =
  | { kind: "INCORRECT" }
  | { kind: "EXPIRED" }
  | { kind: "ASK_VERIFY"; verificationId: string; verificationSid: string };

const newestRow = (tx: Tx, owner: StartOwner) =>
  tx.phoneVerification.findFirst({ where: rowsOf(owner), orderBy: [{ createdAt: "desc" }, { id: "desc" }] });

/** Counts a check on the owner's newest row, whatever its status. The caller holds the owner's row lock. */
export async function countCheck(tx: Tx, owner: StartOwner, now: Date): Promise<CountedCheck> {
  const newest = await newestRow(tx, owner);
  // No row, or one too old to be open, which the hourly sum doesn't count: answered without a
  // write, so checks against it can't add rows' worth of updates unbounded. Status-blind.
  if (!newest || newest.createdAt < new Date(now.getTime() - CHECK_WINDOW_MS)) return { kind: "EXPIRED" };
  const { checkCount } = await tx.phoneVerification.update({
    where: { id: newest.id },
    data: { checkCount: { increment: 1 } },
    select: { checkCount: true },
  });

  const open = !newest.consumedAt && !newest.supersededAt && newest.expiresAt > now;
  if (!open || checkCount > MAX_CHECKS_PER_VERIFICATION) return { kind: "EXPIRED" };
  if (newest.sendStatus !== "SENT" || !newest.verificationSid) return { kind: "INCORRECT" };
  return { kind: "ASK_VERIFY", verificationId: newest.id, verificationSid: newest.verificationSid };
}

/** The row Verify approved, if it is still its owner's newest, open and holding its phone; else null. */
export async function findOpenVerification(
  tx: Tx,
  owner: StartOwner,
  verificationId: string,
  now: Date,
): Promise<{ id: string; phone: string } | null> {
  const newest = await newestRow(tx, owner);
  const stillOpen =
    newest?.id === verificationId &&
    newest.sendStatus === "SENT" &&
    !newest.consumedAt &&
    !newest.supersededAt &&
    newest.expiresAt > now;
  return stillOpen && newest.phone !== null ? { id: newest.id, phone: newest.phone } : null;
}

/** Closes a row whose code was right: consumed, its phone and Verify id gone. */
export async function closeVerified(tx: Tx, verificationId: string, now: Date): Promise<void> {
  await tx.phoneVerification.update({ where: { id: verificationId }, data: { consumedAt: now, ...CLOSED_DATA } });
}

/**
 * A check (ADR-008 decisions 2 and 5): counts the check on the account's newest row and commits,
 * then asks Verify by the row's verification id, then, on approval, writes the row's phone to the
 * account in a second transaction, only if that row is still the newest and open.
 *
 * Every check counts toward the row's 5 and the account's 10 an hour, whatever the row's status,
 * and a row not yet SENT (RESERVED, FAILED or SUPPRESSED) answers like a wrong code without asking
 * Verify. So a suppressed start can't be told from a sent one whose code was mistyped, and a row
 * stuck in RESERVED is bounded too. Verify's "not found" also answers INCORRECT: Verify may share a
 * pending verification per number across accounts, whose checks can spend its attempts.
 */
export async function checkPhoneVerification(
  prisma: PrismaClient,
  userId: string,
  code: string,
  provider: PhoneVerifyProvider,
  now: Date = new Date(),
): Promise<CheckOutcome> {
  const caps = otpCaps();
  const counted = await prisma.$transaction(async (tx): Promise<CountedCheck | CheckOutcome> => {
    if (!(await lockAccount(tx, userId))) return { kind: "NO_ACCOUNT" };
    await lockOtp(tx, `account:${userId}`);

    const windowStart = new Date(now.getTime() - CHECK_WINDOW_MS);
    const recent = await tx.phoneVerification.findMany({
      where: { userId, purpose: "ACCOUNT", createdAt: { gte: windowStart }, checkCount: { gt: 0 } },
      select: { createdAt: true, checkCount: true },
      orderBy: { createdAt: "asc" },
    });
    if (recent.reduce((sum, row) => sum + row.checkCount, 0) >= caps.checksHour) {
      const oldest = recent[0]?.createdAt.getTime() ?? now.getTime();
      return { kind: "RATE_LIMITED", retryAfterSeconds: secondsUntil(oldest + CHECK_WINDOW_MS, now) };
    }

    return countCheck(tx, { purpose: "ACCOUNT", userId }, now);
  });
  if (counted.kind !== "ASK_VERIFY") return counted;

  // No lock is held while Verify answers.
  const verdict = await provider.check(counted.verificationSid, code);
  if (verdict === "UNAVAILABLE") return { kind: "UNAVAILABLE" };
  if (verdict !== "APPROVED") return { kind: "INCORRECT" };
  return bindVerifiedPhone(prisma, userId, counted.verificationId);
}

/**
 * The success transaction: under the account's row lock, re-reads the newest row, and only if it
 * is still the one Verify approved and still open, writes its phone to the account as verified,
 * closes it and audits it (no phone). A newer start or a phone change made while Verify answered
 * closed the row, so nothing is written (ADR-008: start for A, PATCH to B, check A's code).
 */
async function bindVerifiedPhone(prisma: PrismaClient, userId: string, verificationId: string): Promise<CheckOutcome> {
  return prisma.$transaction(async (tx): Promise<CheckOutcome> => {
    if (!(await lockAccount(tx, userId))) return { kind: "NO_ACCOUNT" };
    const now = new Date();
    const open = await findOpenVerification(tx, { purpose: "ACCOUNT", userId }, verificationId, now);
    if (!open) return { kind: "EXPIRED" };

    // Setting both in one update keeps the time: the trigger clears it only when the phone changes alone.
    await tx.user.update({ where: { id: userId }, data: { phone: open.phone, phoneVerifiedAt: now } });
    await closeVerified(tx, open.id, now);
    // Never the phone (PII): the trail records that it was verified.
    await tx.auditLog.create({
      data: { actorId: userId, action: PHONE_VERIFIED_ACTION, entityType: "User", entityId: userId },
    });
    return { kind: "VERIFIED" };
  });
}

/**
 * Closes the account's open rows when its phone changes (`PATCH /auth/me`, in its transaction, after
 * the account's row lock), so a code already sent to the old number can't verify anything.
 */
export async function closeOpenPhoneVerifications(tx: Tx, userId: string, now: Date = new Date()): Promise<void> {
  await closeOpenVerifications(tx, { purpose: "ACCOUNT", userId }, now);
}

/**
 * The ledger's part of the 48-hour sweep (ADR-008 decision 2): nulls the phone and Verify id of
 * every row past its 10 minutes, and deletes rows older than 48 hours, which outlive every cap
 * window. Residual risk 6: it runs only while the API gets traffic.
 */
export async function sweepPhoneVerifications(prisma: PrismaClient, now: Date = new Date()): Promise<void> {
  await prisma.phoneVerification.updateMany({
    where: { expiresAt: { lt: now }, OR: [{ phone: { not: null } }, { verificationSid: { not: null } }] },
    data: CLOSED_DATA,
  });
  await prisma.phoneVerification.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - RECIPIENT_HASH_RETENTION_MS) } },
  });
}

/**
 * QM-213's after-response sweep, extended rather than duplicated: one throttle (at most every 10
 * minutes per API process) for both ledgers and for old walk-ins' names and phones (QM-228), run
 * after alert dispatches, so after joins, walk-ins, calls and moves, and after phone starts and checks. Each sweep
 * runs whatever the others do, and each failure is reported.
 */
export async function sweepSendLedgersThrottled(prisma: PrismaClient, now: Date = new Date()): Promise<void> {
  if (!shouldSweepNow(now)) return;
  const ledgers = await Promise.allSettled([sweepRecipientHashes(prisma, now), sweepPhoneVerifications(prisma, now)]);
  // After the ledgers, not beside them: it updates NotificationLog rows too.
  const walkIns = await Promise.allSettled([eraseOldWalkInDetails(prisma, now)]);
  for (const result of [...ledgers, ...walkIns]) {
    if (result.status === "rejected") Sentry.captureException(result.reason);
  }
}
