import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * QM-214, ADR-008 decision 9: a verified phone proves only that the account's holder read a code
 * sent to it. It is never a sign-in, reset or recovery factor (QM-80 would need its own ADR). So
 * only these modules may mention the verification, as text, which catches `select`, `where` and
 * `$queryRaw` uses alike: the alert dispatchers, the join route, a ticket's alerts switch,
 * `auth/me` and its profile, the verify routes, account deletion, and the ledger's caps helper
 * (with its sweep) and its provider; and QM-215's walk-in desk code: its two staff routes, its
 * module, whether it can run, and the desk's live queue, which shows a walk-in's confirmation
 * (`QueueEntry.phoneVerifiedAt`, no account).
 * Files are named one by one, never a directory, so sign-in, reset and recovery code anywhere,
 * `lib/auth/**` included, fails this test if it starts reading the flag. Tests don't sign anyone
 * in, so test files and `src/test/` are not scanned.
 */
const ALLOWED = [
  "app/api/v1/auth/me/route.ts",
  "app/api/v1/auth/phone/verify/check/route.ts",
  "app/api/v1/auth/phone/verify/start/route.ts",
  "app/api/v1/queue/[id]/phone/verify/check/route.ts",
  "app/api/v1/queue/[id]/phone/verify/start/route.ts",
  "app/api/v1/queue/join/route.ts",
  "app/api/v1/queue/live/route.ts",
  "lib/account/deleteAccount.ts",
  "lib/auth/profile.ts",
  "lib/notifications/dispatcher.ts",
  "lib/notifications/phoneVerifyCaps.ts",
  "lib/notifications/verifyProvider.ts",
  "lib/notifications/walkInAlerts.ts",
  "lib/notifications/walkInPhoneCode.ts",
  // QM-223: turning a ticket's alerts on needs a verified phone (ADR-008 decision 4).
  "lib/queue/ticketAlerts.ts",
];

// `phoneVerified` also matches `phoneVerifiedAt` and the profile DTO's field, and the profile's
// select and mapper are caught by name, so no module can read the flag through the profile.
const MENTION = /phoneVerified|phoneVerification|PhoneVerification|PROFILE_SELECT|toProfile/;
const SRC = fileURLToPath(new URL("..", import.meta.url));

function sources(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.startsWith(`test${sep}`))
    .map((file) => file.split(sep).join("/"))
    .sort();
}

describe("phone verification is never a login factor (QM-214, ADR-008 decision 9)", () => {
  it("is mentioned only by the allowlisted modules", () => {
    const mentioning = sources().filter((file) => MENTION.test(readFileSync(join(SRC, file), "utf8")));
    expect(mentioning.filter((file) => !ALLOWED.includes(file))).toEqual([]);
  });

  it("scans for real: the dispatcher, which reads the flag, is found", () => {
    const mentioning = sources().filter((file) => MENTION.test(readFileSync(join(SRC, file), "utf8")));
    expect(mentioning).toContain("lib/notifications/dispatcher.ts");
    expect(mentioning).toContain("app/api/v1/auth/phone/verify/check/route.ts");
  });
});
