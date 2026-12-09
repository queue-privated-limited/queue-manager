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
import { hashPassword } from "./password";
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

  const pending = (email: string) =>
    createPendingSignup(db, { name: "Asha", email, chosenPasswordHash, phone: "+919876543210", role: "USER" });

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    chosenPasswordHash = await hashPassword(PASSWORD);
    await db.organization.create({ data: { id: orgId, name: "QM-112 Clinic", slug: orgId } });
    await db.serviceLocation.create({ data: { id: locationId, organizationId: orgId, name: "Desk" } });
    await db.user.create({ data: { id: `${run}_owner`, name: "Owner", email: address("owner"), passwordHash: "x", role: "SERVICE_PROVIDER" } });
  });

  afterAll(async () => {
    const users = await db.user.findMany({ where: { email: { endsWith: `@${run}.example` } }, select: { id: true } });
    await db.auditLog.deleteMany({
      where: { OR: [{ entityId: { in: users.map((u) => u.id) } }, { entityId: { startsWith: locationId } }, { actorId: `${run}_owner` }] },
    });
    await db.user.deleteMany({ where: { email: { endsWith: `@${run}.example` } } });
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

  it("creates one account when the same link is followed twice at once", async () => {
    const email = address("same_link");
    const token = await pending(email);
    const results = await Promise.all([confirmPendingSignup(db, token, PASSWORD), confirmPendingSignup(db, token, PASSWORD)]);
    expect(results.map((r) => (r.ok ? "ok" : r.code)).sort()).toEqual(["VERIFICATION_LINK_USED", "ok"]);
    expect(await db.user.count({ where: { email } })).toBe(1);
  });

  it("gives the address to one of two sign-ups confirmed at once; the other is told it is taken", async () => {
    const email = address("two_signups");
    const [first, second] = [await pending(email), await pending(email)];
    const results = await Promise.all([confirmPendingSignup(db, first, PASSWORD), confirmPendingSignup(db, second, PASSWORD)]);
    expect(results.map((r) => (r.ok ? "ok" : r.code)).sort()).toEqual(["EMAIL_EXISTS", "ok"]);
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
    const createdAt = new Date("2026-01-02T03:04:05.000Z");
    const rollback = new Error("rollback");
    await expect(
      db.$transaction(async (tx) => {
        await tx.user.createMany({
          data: [
            { email: address("legacy_member"), name: "Member", passwordHash: "x", role: "USER", createdAt },
            { email: address("legacy_invite"), name: "Invite", passwordHash: "x", role: "OPERATOR", createdAt, pendingInviteAt: createdAt },
          ],
        });
        await tx.$executeRawUnsafe(backfill);
        const rows = await tx.user.findMany({ where: { email: { startsWith: "legacy_" } }, orderBy: { email: "asc" } });
        expect(rows.map((r) => [r.email.split("@")[0], r.emailVerifiedAt])).toEqual([
          ["legacy_invite", null],
          ["legacy_member", createdAt],
        ]);
        throw rollback; // leave the shared test database as it was
      }),
    ).rejects.toBe(rollback);
  });
});
