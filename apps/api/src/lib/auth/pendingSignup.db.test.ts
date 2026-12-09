import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
import { POST as resetPasswordPost } from "@/app/api/v1/auth/reset-password/route";
import * as resendModule from "@/lib/email/resend";
import { inviteOperator } from "@/lib/operators/operators";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { testDatabaseUrl } from "@/test/testDatabase";
import { deleteAccountData } from "@/lib/account/deleteAccount";
import { hashPassword, hashToken } from "./password";
import { confirmPendingSignup, createPendingSignup, findOwnPendingSignup, storePendingSignup } from "./pendingSignup";

/**
 * QM-112: sign-up confirmation against a real Postgres: what two requests at the same moment do,
 * and the migration's backfill. Runs when TEST_DATABASE_URL names a migrated test database (CI
 * sets it); the test adds and removes its own rows.
 */
const url = testDatabaseUrl();

const run = `qm112${Date.now().toString(36)}`;
const address = (name: string) => `${name}@${run}.example`;
const PASSWORD = "MyOwnPassword1";

it.runIf(!url && process.env.CI)("needs TEST_DATABASE_URL in CI", () => {
  expect.fail("TEST_DATABASE_URL is not set, so the sign-up confirmation database tests did not run");
});

describe.skipIf(!url)("sign-up confirmation against Postgres (QM-112)", () => {
  let db: PrismaClient;
  let chosenPasswordHash: string;
  const orgId = `${run}_org`;
  const locationId = `${run}_loc`;
  const otherSuiteUserId = `${run}_other_suite`;

  const pending = (email: string) =>
    createPendingSignup(db, { name: "Asha", email, chosenPasswordHash, phone: "+919876543210", role: "USER" });

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    chosenPasswordHash = await hashPassword(PASSWORD);
    await db.organization.create({ data: { id: orgId, name: "QM-112 Clinic", slug: orgId } });
    await db.serviceLocation.create({ data: { id: locationId, organizationId: orgId, name: "Desk" } });
    await db.user.create({ data: { id: `${run}_owner`, name: "Owner", email: address("owner"), passwordHash: "x", role: "SERVICE_PROVIDER" } });
    // QM-125: the database is shared with the other *.db.test.ts files, which run at the same
    // time. This holds one of their accounts, like the legacy_access@… one operators.db.test.ts
    // keeps while it runs, so a test here that reads rows it didn't make fails every time, not now
    // and then.
    await db.user.create({ data: { id: otherSuiteUserId, name: "Legacy", email: `legacy_access@${run}.other.example`, passwordHash: "x", role: "OPERATOR" } });
  });

  afterAll(async () => {
    const users = await db.user.findMany({ where: { email: { endsWith: `@${run}.example` } }, select: { id: true } });
    await db.auditLog.deleteMany({
      where: { OR: [{ entityId: { in: users.map((u) => u.id) } }, { entityId: { startsWith: locationId } }, { actorId: `${run}_owner` }] },
    });
    await db.user.deleteMany({ where: { OR: [{ email: { endsWith: `@${run}.example` } }, { id: otherSuiteUserId }] } });
    await db.pendingSignup.deleteMany({ where: { email: { endsWith: `@${run}.example` } } });
    await db.organization.deleteMany({ where: { id: orgId } });
    await db.$disconnect();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
    process.env.WEB_APP_URL = "https://app.example.com";
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
  });

  it("stores at most 3 waiting sign-ups per address and finds the first-stored one among them", async () => {
    const email = address("flooded");
    const data = (hash: string) => ({ name: "Asha", email, chosenPasswordHash: hash, role: "USER" as const });
    expect(await storePendingSignup(db, data(chosenPasswordHash), "198.51.100.7")).not.toBeNull();
    const strangerHash = await hashPassword("Stranger-pass-1");
    for (let i = 0; i < 4; i += 1) await storePendingSignup(db, data(strangerHash), `203.0.113.${i + 1}`);
    expect(await db.pendingSignup.count({ where: { email } })).toBe(3);
    expect(await findOwnPendingSignup(db, email, PASSWORD)).not.toBeNull();
  });

  it("stores at most 3 waiting sign-ups for one address even when 6 arrive at once", async () => {
    const email = address("burst");
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        storePendingSignup(db, { name: "Asha", email, chosenPasswordHash, role: "USER" }, `203.0.113.${100 + i}`),
      ),
    );
    expect(results.filter((token) => token !== null)).toHaveLength(3);
    expect(await db.pendingSignup.count({ where: { email } })).toBe(3);
  });

  // Security review (QM-50 erasure): a sign-up must not outlive the account its address got.
  it("keeps nothing of an address's sign-ups once one is confirmed, so a deleted account can't come back", async () => {
    const email = address("erased");
    const [a, b] = [await pending(email), await pending(email)];
    const confirmed = await confirmPendingSignup(db, a, PASSWORD);
    expect(confirmed.ok).toBe(true);
    // No row keeps the address, the name, the phone or the password hash.
    expect(await db.pendingSignup.count({ where: { email } })).toBe(0);
    const used = await db.pendingSignup.findUniqueOrThrow({ where: { tokenHash: hashToken(a) } });
    expect(used).toMatchObject({ email: "", name: "", phone: null, dob: null, chosenPasswordHash: "" });

    await db.$transaction((tx) => deleteAccountData(tx, confirmed.ok ? confirmed.userId : ""));
    const again = await confirmPendingSignup(db, b, PASSWORD);
    expect(again).toEqual({ ok: false, code: "VERIFICATION_LINK_INVALID" });
    expect(await db.user.findUnique({ where: { email } })).toBeNull();
    // The used link still says so after the account is gone.
    expect(await confirmPendingSignup(db, a, PASSWORD)).toEqual({ ok: false, code: "VERIFICATION_LINK_USED" });
  });

  it("deletes the address's waiting sign-ups with the account", async () => {
    const email = address("deleted_with_account");
    const token = await pending(email);
    const confirmed = await confirmPendingSignup(db, token, PASSWORD);
    // A row left over some other way (none should be) still goes with the account.
    await pending(email);
    await db.$transaction((tx) => deleteAccountData(tx, confirmed.ok ? confirmed.userId : ""));
    expect(await db.pendingSignup.count({ where: { email } })).toBe(0);
  });

  it("leaves other people's sign-ups when an invite nobody accepted is deleted", async () => {
    const email = address("invite_deleted");
    vi.spyOn(resendModule, "sendEmail").mockResolvedValue({ ok: true, id: "email_1" });
    await pending(email);
    const invited = await inviteOperator(db, { actorId: `${run}_owner`, organizationId: orgId, locationId, name: "Desk", email });
    expect(invited.ok).toBe(true);
    const invitee = await db.user.findUniqueOrThrow({ where: { email } });
    await db.$transaction((tx) => deleteAccountData(tx, invitee.id));
    expect(await db.pendingSignup.count({ where: { email } })).toBe(1);
  });

  it("creates one account when the same link is followed twice at once", async () => {
    const email = address("same_link");
    const token = await pending(email);
    const results = await Promise.all([confirmPendingSignup(db, token, PASSWORD), confirmPendingSignup(db, token, PASSWORD)]);
    expect(results.map((r) => (r.ok ? "ok" : r.code)).sort()).toEqual(["VERIFICATION_LINK_USED", "ok"]);
    expect(await db.user.count({ where: { email } })).toBe(1);
  });

  it("gives the address to one of two sign-ups confirmed at once; the other's link no longer works", async () => {
    const email = address("two_signups");
    const [first, second] = [await pending(email), await pending(email)];
    const results = await Promise.all([confirmPendingSignup(db, first, PASSWORD), confirmPendingSignup(db, second, PASSWORD)]);
    expect(results.map((r) => (r.ok ? "ok" : r.code)).sort()).toEqual(["VERIFICATION_LINK_INVALID", "ok"]);
    const account = await db.user.findUniqueOrThrow({ where: { email } });
    expect(account.emailVerifiedAt).toBeInstanceOf(Date);
  });

  it("never leaves both an operator and a sign-up holding the address when the invitee sets a password at the same moment", async () => {
    const email = address("racing_invite");
    vi.spyOn(resendModule, "sendEmail").mockResolvedValue({ ok: true, id: "email_1" });
    const token = await pending(email);
    const invited = await inviteOperator(db, { actorId: `${run}_owner`, organizationId: orgId, locationId, name: "Desk", email });
    expect(invited.ok).toBe(true);
    const inviteToken = /token=([a-f0-9]+)&invite=1/.exec(vi.mocked(resendModule.sendEmail).mock.calls[0]![0].text)![1];

    const [confirmed, setPassword] = await Promise.all([
      confirmPendingSignup(db, token, PASSWORD),
      resetPasswordPost(
        new Request("http://localhost/api/v1/auth/reset-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: inviteToken, newPassword: "DeskPassword99" }),
        }),
      ).then((r) => r.status),
    ]);
    // Either the sign-up was confirmed first (the invite is cancelled and its link refused), or
    // the invitee set a password first (the sign-up is told the address is taken).
    expect([`ok 400`, `EMAIL_EXISTS 200`]).toContain(`${confirmed.ok ? "ok" : confirmed.code} ${setPassword}`);
    const account = await db.user.findUniqueOrThrow({ where: { email } });
    expect(account.role).toBe(confirmed.ok ? "USER" : "OPERATOR");
    expect(account.emailVerifiedAt).toBeInstanceOf(Date);
  });

  it("backfills existing accounts as confirmed, except invites nobody accepted (the migration's UPDATE)", async () => {
    const sql = readFileSync(
      join(__dirname, "../../../prisma/migrations/20261209131311_add_email_verification/migration.sql"),
      "utf8",
    );
    const backfill = /UPDATE "User"[^;]+;/.exec(sql)![0];
    // QM-125: the statement names "User" unqualified and updates every row it matches. Run on the
    // shared table, it locked the other suites' accounts until this transaction ended, and reading
    // back took theirs too. A temporary table of the same shape shadows the shared one for this
    // transaction (Postgres looks in pg_temp first), so the statement and the read reach only the
    // two rows made here. The transaction still rolls back, so if the shadowing ever stopped
    // working the statement would leave the shared accounts as they were.
    let rows: Array<{ email: string; emailVerifiedAt: string | null }> = [];
    const rollback = new Error("rollback");
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`CREATE TEMP TABLE "User" (LIKE public."User" INCLUDING DEFAULTS) ON COMMIT DROP`);
        await tx.$executeRawUnsafe(`
          INSERT INTO "User" (id, name, email, "passwordHash", role, "createdAt", "updatedAt", "pendingInviteAt") VALUES
            ('member', 'Member', 'legacy_member', 'x', 'USER', '2026-01-02 03:04:05', '2026-01-02 03:04:05', NULL),
            ('invite', 'Invite', 'legacy_invite', 'x', 'OPERATOR', '2026-01-02 03:04:05', '2026-01-02 03:04:05', '2026-01-02 03:04:05')`);
        await tx.$executeRawUnsafe(backfill);
        rows = await tx.$queryRawUnsafe(`SELECT email, "emailVerifiedAt"::text AS "emailVerifiedAt" FROM "User" ORDER BY email`);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(rows.map((r) => [r.email, r.emailVerifiedAt])).toEqual([
      ["legacy_invite", null],
      ["legacy_member", "2026-01-02 03:04:05"],
    ]);
  });
});
