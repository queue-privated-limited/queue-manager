import { createHmac } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import type { Prisma } from "../../../generated/prisma/client";
import { getJwtAccessSecret } from "../auth/jwt";

/**
 * The machinery behind durable send caps (QM-213), shared by every ledger that caps paid messages
 * to a phone: text alerts (`textAlertGuard.ts`, ledger `NotificationLog`) and, per ADR-008
 * decision 5, phone verification codes (QM-214, ledger `PhoneVerification`). Each ledger keeps its
 * own rows, budgets and lock namespace; what is shared is here, so the two can't drift apart:
 *
 * - `lockCapKey`: a transaction-scoped advisory lock, taken in the fixed order global, then
 *   organization, then account, then recipient (`CAP_LOCK_ORDER`), under a key namespaced by ledger
 *   (`text-alert:...`, `otp:...`). A transaction takes one ledger's keys, never both.
 * - `recipientHash`: the keyed hash of an E.164 number, the same in every ledger.
 * - `PROVIDER_NOT_REACHED_CODES`: the counting rule. Reserved, sent, and failed rows count, except a
 *   failure with one of these codes, which never reached the provider and so was neither sent nor
 *   billed. Refused (suppressed) attempts never count.
 * - `readCapEnv`: a cap from env with its default; anything but a whole number fails closed as 0.
 * - `reportBudgetSpent`: the Sentry report when a global budget is spent, once per process per day.
 * - `shouldSweepNow`: the after-response sweep's throttle, at most once every 10 minutes per process.
 */

type Tx = Pick<Prisma.TransactionClient, "$queryRaw">;

/** The order every cap transaction takes its keys in. Skipping a level is fine; reordering isn't. */
export const CAP_LOCK_ORDER = ["global", "organization", "account", "recipient"] as const;

/**
 * A transaction-scoped advisory lock on `key`, in the two-key form with 213: a lock class apart from
 * the queue's locks (`lib/queue/locks.ts`) and the one-key sign-up locks. Take keys in
 * `CAP_LOCK_ORDER` and never while holding a queue lock, so cap transactions can't deadlock.
 */
export async function lockCapKey(tx: Tx, key: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(213, hashtext(${key}))`;
}

/**
 * HMAC-SHA-256 of a destination number (E.164) in hex, with a key derived from JWT_SECRET for this
 * one purpose (the QM-104 pattern, `inviteAddressHash`). It lets a per-phone cap count across
 * accounts and survive an account's deletion without storing the number. It is keyed, not
 * irreversible: whoever holds the secret can try every Indian mobile number. Rotating JWT_SECRET
 * resets the per-phone counts for a day (accepted in QM-72).
 */
export function recipientHash(phoneNumber: string): string {
  const key = createHmac("sha256", getJwtAccessSecret()).update("qm:notifications:recipient:v1").digest();
  return createHmac("sha256", key).update(phoneNumber).digest("hex");
}

/**
 * Failure codes for a send that never reached the provider: nothing sent or billed, so not counted.
 * A ledger whose provider has its own "not configured" code (QM-214's Verify) adds it here.
 */
export const PROVIDER_NOT_REACHED_CODES: readonly string[] = [
  "SMS_PROVIDER_NOT_CONFIGURED",
  "WHATSAPP_PROVIDER_NOT_CONFIGURED",
];

const DAY_MS = 24 * 60 * 60 * 1000;
/** Caps count over this rolling window. */
export const CAP_WINDOW_MS = DAY_MS;
/** How long a recipient hash is kept: the caps look back 24 hours; QM-72 accepted up to 48. */
export const RECIPIENT_HASH_RETENTION_MS = 2 * DAY_MS;

/**
 * A cap from env: `fallback` when unset or empty, the number when it is a whole number, otherwise 0
 * (fail closed: nothing goes out until it is fixed). A bad value is named, never echoed, in the
 * server log and Sentry, so the stop isn't silent.
 */
export function readCapEnv(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (/^\d{1,9}$/.test(raw)) return Number(raw);
  // Caps are read on every send: report each bad variable once per process, not once per send.
  if (!misconfiguredReported.has(name)) {
    misconfiguredReported.add(name);
    console.error(`[notifications] ${name} is not a whole number, so nothing it caps goes out until it is fixed`);
    Sentry.captureMessage("Send cap misconfigured", {
      level: "error",
      tags: { variable: name },
      fingerprint: ["send-cap-misconfigured", name],
    });
  }
  return 0;
}

const misconfiguredReported = new Set<string>();
const budgetReported = new Map<string, string>();

/**
 * Reports a spent global budget (`budget`, a fixed name such as `text-alert`) to Sentry and the
 * server log, at most once per process per UTC day. `tags` must be fixed facts (channel, kind),
 * never a number, account or ticket. Sending stays refused either way: the caller fails closed.
 */
export function reportBudgetSpent(budget: string, tags: Record<string, string>, now: Date = new Date()): void {
  const day = now.toISOString().slice(0, 10);
  if (budgetReported.get(budget) === day) return;
  budgetReported.set(budget, day);
  console.error(`[notifications] global ${budget} budget reached; nothing more is sent until the 24-hour window frees`);
  Sentry.captureMessage("Global send budget reached", {
    level: "error",
    tags: { ...tags, budget },
    fingerprint: ["send-budget-spent", budget],
  });
}

/** How often, at most, one process runs the after-response sweep. */
export const SWEEP_INTERVAL_MS = 10 * 60 * 1000;
let lastSweepAt: number | null = null;

/**
 * True, and remembered, when this process hasn't swept in the last 10 minutes. The time is taken
 * before the sweep runs, so a sweep that throws (reported by its caller) waits 10 minutes too.
 */
export function shouldSweepNow(now: Date = new Date()): boolean {
  if (lastSweepAt !== null && now.getTime() - lastSweepAt < SWEEP_INTERVAL_MS) return false;
  lastSweepAt = now.getTime();
  return true;
}

/** Test-only: forget the once-a-day reports and the sweep throttle. */
export function resetSendCapStateForTests(): void {
  misconfiguredReported.clear();
  budgetReported.clear();
  lastSweepAt = null;
}
