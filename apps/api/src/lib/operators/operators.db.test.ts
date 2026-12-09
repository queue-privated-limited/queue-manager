import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
import { POST as forgotPasswordPost } from "@/app/api/v1/auth/forgot-password/route";
import { POST as registerPost } from "@/app/api/v1/auth/register/route";
import { POST as resetPasswordPost } from "@/app/api/v1/auth/reset-password/route";
import { POST as verifyEmailPost } from "@/app/api/v1/auth/verify-email/route";
import { deleteAccountData } from "@/lib/account/deleteAccount";
import { inviteAddressHash } from "@/lib/audit/inviteRefusal";
import { upsertWithKnownPassword } from "@/lib/auth/accountPassword";
import * as resendModule from "@/lib/email/resend";
import * as prismaModule from "@/lib/prisma";
import { verifyLocationStaffAccess, workingAssignmentWhere } from "@/lib/queue/access";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { testDatabaseUrl } from "@/test/testDatabase";
import {
  inviteOperator,
  listLocationOperators,
  cancelInviteForConfirmedSignup,
  eraseOldRefusedAddresses,
  recordInviteRefusal,
  removeOperator,
  sweepLapsedInvites,
  type InviteResult,
} from "./operators";

/**
 * QM-67: operator invites and removals against a real Postgres. The row locks, the cascade when
 * an unused account is deleted, relation filters and what two requests at the same moment do
 * can't be shown with a mocked client. Runs when TEST_DATABASE_URL names a migrated database whose
 * name contains "test" (CI sets it); the test adds and removes its own rows.
 */
const url = testDatabaseUrl();

const run = `qm67${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const address = (name: string) => `${name}@${run}.example`;

// In CI a missing database is a broken pipeline, not a reason to pass without running.
it.runIf(!url && process.env.CI)("needs TEST_DATABASE_URL in CI", () => {
  expect.fail("TEST_DATABASE_URL is not set, so the operator database tests did not run");
});

describe.skipIf(!url)("operator management against Postgres (QM-67)", () => {
  let db: PrismaClient;
  let send: MockInstance<typeof resendModule.sendEmail>;

  /** Accounts the tests invited: a deleted one leaves an audit row keyed by its ID alone. */
  const invitedIds = new Set<string>();

  const invite = (org: "a" | "b", location: string, email: string): Promise<InviteResult> =>
    inviteOperator(db, { actorId: id(`owner_${org}`), organizationId: id(`org_${org}`), locationId: id(location), name: "Desk", email });
  const remove = (org: "a" | "b", location: string, userId: string) =>
    removeOperator(db, { actorId: id(`owner_${org}`), locationId: id(location), userId });
  const outcome = (result: InviteResult) => (result.ok ? result.outcome : result.refusal.code);
  const invited = async (org: "a" | "b", location: string, email: string) => {
    const result = await invite(org, location, email);
    if (!result.ok) throw new Error(`invite refused: ${result.refusal.code}`);
    invitedIds.add(result.operator.id);
    return result;
  };
  const lastToken = () => /token=([a-f0-9]+)&invite=1/.exec(send.mock.calls.at(-1)![0].text)![1]!;
  const setPassword = async (token: string) =>
    (
      await resetPasswordPost(
        new Request("http://localhost/api/v1/auth/reset-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, newPassword: "MyOwnPassword1" }),
        }),
      )
    ).status;
  /** How one address is listed at a location (a… belong to clinic A, b… to B); null when it isn't. The tests share the locations. */
  const listedAs = async (location: string, email: string) =>
    (await listLocationOperators(db, { id: id(location), organizationId: id(`org_${location[0]}`) })).find((o) => o.email === email)?.status ?? null;
  const liveLinks = (userId: string) => db.passwordResetToken.count({ where: { userId, usedAt: null } });

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.createMany({
      data: [
        { id: id("org_a"), name: "QM-67 Clinic A", slug: id("org_a") },
        { id: id("org_b"), name: "QM-67 Clinic B", slug: id("org_b") },
      ],
    });
    await db.user.createMany({
      data: [
        { id: id("owner_a"), name: "Owner A", email: address("owner_a"), passwordHash: "x", role: "SERVICE_PROVIDER" },
        { id: id("owner_b"), name: "Owner B", email: address("owner_b"), passwordHash: "x", role: "SERVICE_PROVIDER" },
      ],
    });
    await db.serviceLocation.createMany({
      data: [
        { id: id("a1"), organizationId: id("org_a"), name: "A one" },
        { id: id("a2"), organizationId: id("org_a"), name: "A two" },
        { id: id("b1"), organizationId: id("org_b"), name: "B one" },
      ],
    });
  });

  afterAll(async () => {
    await db.auditLog.deleteMany({
      where: { OR: [{ entityId: { startsWith: run } }, { entityId: { in: [...invitedIds] } }, { actorId: { startsWith: run } }] },
    });
    await db.user.deleteMany({ where: { email: { endsWith: `@${run}.example` } } });
    await db.pendingSignup.deleteMany({ where: { email: { endsWith: `@${run}.example` } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
    process.env.WEB_APP_URL = "https://app.example.com";
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
    send = vi.spyOn(resendModule, "sendEmail").mockResolvedValue({ ok: true, id: "email_1" });
  });

  it("runs an invite from link to password, with an expired link refused and replaced", async () => {
    const email = address("desk");
    const first = await invited("a", "a1", email);
    expect(first.outcome).toBe("INVITE_SENT");
    const firstToken = lastToken();
    const stored = await db.passwordResetToken.findFirstOrThrow({ where: { userId: first.operator.id } });
    expect(Math.round((stored.expiresAt.getTime() - Date.now()) / 3_600_000)).toBe(72);
    expect(await listedAs("a1", email)).toBe("INVITE_PENDING");

    await db.passwordResetToken.update({ where: { id: stored.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await listedAs("a1", email)).toBe("INVITE_EXPIRED");
    expect(await setPassword(firstToken)).toBe(400);

    await invited("a", "a1", email);
    const secondToken = lastToken();
    await invited("a", "a1", email);
    const thirdToken = lastToken();
    expect(await setPassword(secondToken)).toBe(400);
    expect(await setPassword(thirdToken)).toBe(200);
    expect(await setPassword(thirdToken)).toBe(400);
    expect(await listedAs("a1", email)).toBe("ACTIVE");

    // Same provider, another location: assigned without an email. Anyone else: refused.
    send.mockClear();
    expect(outcome(await invite("a", "a2", email))).toBe("ASSIGNED");
    expect(send).not.toHaveBeenCalled();
    expect(outcome(await invite("a", "a2", email))).toBe("ALREADY_OPERATOR");
    expect(outcome(await invite("b", "b1", email))).toBe("OPERATOR_AT_ANOTHER_CLINIC");
    expect(outcome(await invite("b", "b1", address("owner_a")))).toBe("ROLE_CONFLICT");
  });

  it("removes an operator: inactive, signed out, audited, access gone there and nowhere else", async () => {
    const email = address("removed");
    const { operator } = await invited("a", "a1", email);
    await setPassword(lastToken());
    await invited("a", "a2", email);
    await db.refreshToken.create({ data: { userId: operator.id, tokenHash: id("session"), expiresAt: new Date(Date.now() + 60_000) } });
    const staff = { sub: operator.id, email, role: "OPERATOR" as const };
    expect((await verifyLocationStaffAccess(db, staff, id("a1"))).ok).toBe(true);

    expect(await remove("a", "a1", operator.id)).toBe(true);
    expect(await remove("a", "a1", operator.id)).toBe(false);
    expect((await verifyLocationStaffAccess(db, staff, id("a1"))).ok).toBe(false);
    expect((await verifyLocationStaffAccess(db, staff, id("a2"))).ok).toBe(true);
    expect(await db.refreshToken.count({ where: { userId: operator.id, revokedAt: null } })).toBe(0);
    expect(
      await db.auditLog.count({ where: { action: "OPERATOR_REMOVED", actorId: id("owner_a"), entityId: `${id("a1")}:${operator.id}` } }),
    ).toBe(1);
    expect(await listedAs("a1", email)).toBeNull();

    // Re-invite reactivates. Removed everywhere, the account stays and no other clinic can take it.
    expect(outcome(await invite("a", "a1", email))).toBe("ASSIGNED");
    expect((await verifyLocationStaffAccess(db, staff, id("a1"))).ok).toBe(true);
    await remove("a", "a1", operator.id);
    await remove("a", "a2", operator.id);
    expect(await db.user.count({ where: { id: operator.id } })).toBe(1);
    expect(outcome(await invite("b", "b1", email))).toBe("OPERATOR_AT_ANOTHER_CLINIC");
  });

  it("deletes an account that never set a password once no location has it, and frees the address", async () => {
    const email = address("typo");
    const { operator } = await invited("a", "a1", email);
    await invited("a", "a2", email);
    const token = lastToken();

    await remove("a", "a1", operator.id);
    expect(await db.user.count({ where: { id: operator.id } })).toBe(1);
    expect(await listedAs("a2", email)).toBe("INVITE_PENDING");

    await remove("a", "a2", operator.id);
    expect(await db.user.count({ where: { email } })).toBe(0);
    expect(await db.passwordResetToken.count({ where: { userId: operator.id } })).toBe(0);
    expect(await setPassword(token)).toBe(400);
    // Free again: another clinic can invite the address as a new account.
    expect(outcome(await invite("b", "b1", email))).toBe("INVITE_SENT");
  });

  it("leaves no working link when the email can't be sent", async () => {
    send.mockResolvedValueOnce({ ok: false, error: "EMAIL_PROVIDER_HTTP_500" });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const email = address("unsent");
    const result = await invited("a", "a1", email);
    expect(result.outcome).toBe("INVITE_NOT_SENT");
    expect(result.operator.status).toBe("INVITE_EXPIRED");
    expect(await liveLinks(result.operator.id)).toBe(0);
    expect(await listedAs("a1", email)).toBe("INVITE_EXPIRED");
  });

  describe("an operator account belongs to the clinic that invited it", () => {
    it("can't be claimed by another clinic when its location is deleted, and still can't once it is restored", async () => {
      const email = address("deleted_location");
      await db.serviceLocation.create({ data: { id: id("a_gone"), organizationId: id("org_a"), name: "A gone" } });
      const { operator } = await invited("a", "a_gone", email);
      await setPassword(lastToken());
      await db.serviceLocation.update({ where: { id: id("a_gone") }, data: { deletedAt: new Date(), isQueueOpen: false } });

      expect(outcome(await invite("b", "b1", email))).toBe("OPERATOR_AT_ANOTHER_CLINIC");
      expect(await db.locationOperator.count({ where: { userId: operator.id, locationId: id("b1") } })).toBe(0);

      // The dev seed brings a deleted location back; the operator must not then serve two clinics.
      await db.serviceLocation.update({ where: { id: id("a_gone") }, data: { deletedAt: null } });
      const staff = { sub: operator.id, email, role: "OPERATOR" as const };
      expect((await verifyLocationStaffAccess(db, staff, id("a_gone"))).ok).toBe(true);
      expect((await verifyLocationStaffAccess(db, staff, id("b1"))).ok).toBe(false);
    });

    it("can't be claimed with no assignment left at all, but its own clinic can assign it again", async () => {
      const email = address("unassigned");
      const { operator } = await invited("a", "a1", email);
      await setPassword(lastToken());
      await db.locationOperator.deleteMany({ where: { userId: operator.id } });

      expect(outcome(await invite("b", "b1", email))).toBe("OPERATOR_AT_ANOTHER_CLINIC");
      expect(outcome(await invite("a", "a2", email))).toBe("ASSIGNED");
    });

    it("gets no access from a stray assignment at another clinic's location", async () => {
      const email = address("stray");
      const { operator } = await invited("a", "a1", email);
      await db.locationOperator.create({ data: { locationId: id("b1"), userId: operator.id } });
      const staff = { sub: operator.id, email, role: "OPERATOR" as const };

      expect((await verifyLocationStaffAccess(db, staff, id("a1"))).ok).toBe(true);
      expect((await verifyLocationStaffAccess(db, staff, id("b1"))).ok).toBe(false);
      const working = await db.locationOperator.findMany({ where: workingAssignmentWhere(operator.id), select: { locationId: true } });
      expect(working.map((w) => w.locationId)).toEqual([id("a1")]);

      // An older account with no recorded owner is judged on the assignment alone.
      const legacy = await db.user.create({ data: { name: "Legacy", email: address("legacy_access"), passwordHash: "x", role: "OPERATOR" } });
      await db.locationOperator.create({ data: { locationId: id("b1"), userId: legacy.id } });
      expect((await verifyLocationStaffAccess(db, { ...staff, sub: legacy.id }, id("b1"))).ok).toBe(true);
    });

    it("can't be claimed by anyone when nothing says whose it is", async () => {
      const orphan = address("orphan");
      const shared = address("shared");
      await db.user.create({ data: { name: "Orphan", email: orphan, passwordHash: "x", role: "OPERATOR" } });
      const both = await db.user.create({ data: { name: "Shared", email: shared, passwordHash: "x", role: "OPERATOR" } });
      await db.locationOperator.createMany({
        data: [
          { locationId: id("a1"), userId: both.id },
          { locationId: id("b1"), userId: both.id },
        ],
      });
      for (const email of [orphan, shared]) {
        expect(outcome(await invite("a", "a2", email))).toBe("OPERATOR_AT_ANOTHER_CLINIC");
        expect(outcome(await invite("b", "b1", email))).toBe("OPERATOR_AT_ANOTHER_CLINIC");
      }
    });
  });

  describe("requests at the same moment", () => {
    it("creates one account when a new address is invited twice", async () => {
      const email = address("twice");
      const both = await Promise.all([invite("a", "a1", email), invite("a", "a2", email)]);
      expect(both.map(outcome).sort()).toEqual(["INVITE_IN_PROGRESS", "INVITE_SENT"]);
      expect(await db.user.count({ where: { email } })).toBe(1);
    });

    it("leaves exactly one working link when a pending operator is re-invited several times", async () => {
      const email = address("resend");
      const { operator } = await invited("a", "a1", email);
      await Promise.all([invite("a", "a1", email), invite("a", "a1", email), invite("a", "a2", email)]);
      expect(await liveLinks(operator.id)).toBe(1);
    });

    it("gives a new address invited by two clinics to only one of them", async () => {
      const email = address("contested");
      const both = await Promise.all([invite("a", "a1", email), invite("b", "b1", email)]);
      expect(both.filter((r) => r.ok)).toHaveLength(1);
      const account = await db.user.findUniqueOrThrow({ where: { email }, include: { operatorAt: true } });
      expect(account.operatorOrganizationId).toBe(id(both[0]!.ok ? "org_a" : "org_b"));
      expect(account.operatorAt).toHaveLength(1);
    });

    it("lets only its own clinic adopt an account with no recorded owner", async () => {
      const email = address("legacy");
      const legacy = await db.user.create({ data: { name: "Legacy", email, passwordHash: "x", role: "OPERATOR" } });
      await db.locationOperator.create({ data: { locationId: id("a2"), userId: legacy.id, isActive: false } });
      const both = await Promise.all([invite("b", "b1", email), invite("a", "a1", email)]);
      expect(both.map(outcome)).toEqual(["OPERATOR_AT_ANOTHER_CLINIC", "ASSIGNED"]);
      expect((await db.user.findUniqueOrThrow({ where: { id: legacy.id } })).operatorOrganizationId).toBe(id("org_a"));
    });

    it("never leaves a working link once the password is set, whichever of set-password and re-invite wins", async () => {
      const email = address("racer");
      const { operator } = await invited("a", "a1", email);
      const token = lastToken();
      const [status, reinvite] = await Promise.all([setPassword(token), invite("a", "a1", email)]);
      // Either the password was set first (the re-invite is told they are already an operator),
      // or the re-invite retired the link first (setting the password is refused).
      expect([`200 ALREADY_OPERATOR`, `400 INVITE_SENT`]).toContain(`${status} ${outcome(reinvite)}`);
      if (status === 200) expect(await liveLinks(operator.id)).toBe(0);
    });
  });

  describe("removing an operator who never set a password", () => {
    it("deletes the account when its only other assignment is at a deleted location", async () => {
      const email = address("half_gone");
      await db.serviceLocation.create({ data: { id: id("a_shut"), organizationId: id("org_a"), name: "A shut" } });
      const { operator } = await invited("a", "a1", email);
      const token = lastToken();
      await invited("a", "a_shut", email);
      await db.serviceLocation.update({ where: { id: id("a_shut") }, data: { deletedAt: new Date(), isQueueOpen: false } });

      expect(await remove("a", "a1", operator.id)).toBe(true);
      expect(await db.user.findUnique({ where: { id: operator.id } })).toBeNull();
      expect(await db.locationOperator.count({ where: { userId: operator.id } })).toBe(0);
      expect(await setPassword(token)).toBe(400);
      expect(await setPassword(lastToken())).toBe(400);
    });

    it("deletes it as any account is deleted: no email left in the audit log, and the deletion recorded", async () => {
      const email = address("scrubbed");
      const { operator } = await invited("a", "a1", email);
      expect(await remove("a", "a1", operator.id)).toBe(true);

      const rows = await db.auditLog.findMany({
        where: { OR: [{ entityId: `${id("a1")}:${operator.id}` }, { entityId: operator.id }] },
      });
      expect(rows.map((row) => row.action).sort()).toEqual(["ACCOUNT_DELETED", "OPERATOR_INVITED", "OPERATOR_REMOVED"]);
      expect(JSON.stringify(rows)).not.toContain(email);
      expect(rows.find((row) => row.action === "OPERATOR_INVITED")!.metadata).toBeNull();
      expect(rows.find((row) => row.action === "ACCOUNT_DELETED")!.actorId).toBeNull();
    });

    it("keeps an invited account that a seed has since given a password, and retires its link", async () => {
      const email = address("seeded");
      const { operator } = await invited("a", "a1", email);
      const token = lastToken();
      await upsertWithKnownPassword(db, {
        email,
        hash: "salt:hash",
        update: { role: "OPERATOR", operatorOrganizationId: id("org_a") },
        create: { name: "Seeded", role: "OPERATOR", operatorOrganizationId: id("org_a") },
      });

      expect((await db.user.findUniqueOrThrow({ where: { id: operator.id } })).pendingInviteAt).toBeNull();
      expect(await liveLinks(operator.id)).toBe(0);
      expect(await setPassword(token)).toBe(400);
      expect(await listedAs("a1", email)).toBe("ACTIVE");
      expect(await remove("a", "a1", operator.id)).toBe(true);
      expect(await db.user.findUnique({ where: { id: operator.id } })).not.toBeNull();
    });

    it("answers a forgot-password request for the account with 200, whichever of it and the removal wins", async () => {
      const email = address("forgetful");
      const { operator } = await invited("a", "a1", email);
      const forgot = forgotPasswordPost(
        new Request("http://localhost/api/v1/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        }),
      );
      const [response, removed] = await Promise.all([forgot, remove("a", "a1", operator.id)]);
      expect(response.status).toBe(200);
      expect(removed).toBe(true);
      expect(await db.user.findUnique({ where: { id: operator.id } })).toBeNull();
      expect(await db.passwordResetToken.count({ where: { userId: operator.id } })).toBe(0);
    });
  });

  it("lists only the operators who can work at the location: not another clinic's with a stray assignment", async () => {
    const email = address("listed_stray");
    const { operator } = await invited("a", "a1", email);
    await setPassword(lastToken());
    await db.locationOperator.create({ data: { locationId: id("b1"), userId: operator.id, isActive: true } });

    expect(await listedAs("a1", email)).toBe("ACTIVE");
    expect(await listedAs("b1", email)).toBeNull();
  });

  it("retires only the link it issued when the email can't be sent", async () => {
    const email = address("unsent");
    const { operator } = await invited("a", "a1", email);
    let ownId = "";
    // A link the invitee asks for themselves while the failing invite email is in flight.
    send.mockImplementationOnce(async () => {
      const own = await db.passwordResetToken.create({
        data: { userId: operator.id, tokenHash: `own_${run}`, expiresAt: new Date(Date.now() + 60_000) },
      });
      ownId = own.id;
      return { ok: false, error: "EMAIL_SEND_FAILED" };
    });

    expect(outcome(await invite("a", "a1", email))).toBe("INVITE_NOT_SENT");
    expect(await setPassword(lastToken())).toBe(400);
    expect((await db.passwordResetToken.findUniqueOrThrow({ where: { id: ownId } })).usedAt).toBeNull();
  });
  // QM-104: an unaccepted invite must not hold the address.
  describe("unaccepted invites", () => {
    const HOURS_72 = 72 * 60 * 60 * 1000;
    const register = async (email: string) =>
      (
        await registerPost(
          new Request("http://localhost/api/v1/auth/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: "Asha", email, password: "MyOwnPassword1", role: "USER", phone: "+919876543210" }),
          }),
        )
      ).status;
    /** QM-112: follows the confirmation link in the latest sign-up email. */
    const confirmSignup = async () => {
      const message = [...send.mock.calls].reverse().find(([m]) => m.text.includes("/verify-email?token="))![0];
      const token = /verify-email\?token=([a-f0-9]+)/.exec(message.text)![1];
      return (
        await verifyEmailPost(
          new Request("http://localhost/api/v1/auth/verify-email", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token, password: "MyOwnPassword1" }),
          }),
        )
      ).status;
    };
    /** Makes the invite as old as `ms` and its links run out, as 72 hours of waiting would. */
    const age = async (userId: string, ms: number) => {
      await db.user.update({ where: { id: userId }, data: { pendingInviteAt: new Date(Date.now() - ms) } });
      await db.passwordResetToken.updateMany({ where: { userId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    };

    // QM-112: a sign-up is confirmed only by the address's owner, so a confirmed one may cancel an
    // invite that could still be accepted. An unconfirmed one changes nothing.
    it("lets a confirmed sign-up cancel a live invite, its link and its assignment, audited", async () => {
      const email = address("registers");
      const { operator } = await invited("a", "a1", email);
      const token = lastToken();

      expect(await register(email)).toBe(202);
      expect(await listedAs("a1", email)).toBe("INVITE_PENDING");
      expect(await db.user.count({ where: { email } })).toBe(1);

      expect(await confirmSignup()).toBe(200);
      const account = await db.user.findUniqueOrThrow({ where: { email } });
      expect(account).toMatchObject({ role: "USER", pendingInviteAt: null, operatorOrganizationId: null });
      expect(account.emailVerifiedAt).toBeInstanceOf(Date);
      expect(account.id).not.toBe(operator.id);
      expect(await db.user.findUnique({ where: { id: operator.id } })).toBeNull();
      expect(await db.locationOperator.count({ where: { userId: operator.id } })).toBe(0);
      expect(await setPassword(token)).toBe(400);
      expect(await listedAs("a1", email)).toBeNull();
      const cancelled = await db.auditLog.findFirstOrThrow({ where: { action: "OPERATOR_INVITE_CANCELLED", entityId: operator.id } });
      expect(cancelled.metadata).toEqual({ reason: "ADDRESS_REGISTERED", organizationId: id("org_a") });
      const invitedRow = await db.auditLog.findFirstOrThrow({ where: { action: "OPERATOR_INVITED", entityId: `${id("a1")}:${operator.id}` } });
      expect(invitedRow.metadata).toBeNull();
    });

    describe("a confirmed sign-up's recheck under the lock", () => {
      const recheck = (userId: string) => db.$transaction((tx) => cancelInviteForConfirmedSignup(tx, userId, new Date()));

      it("refuses an account whose invitee set a password after sign-up first looked, and leaves it as it was", async () => {
        const email = address("recheck_password");
        const { operator } = await invited("a", "a1", email);
        // Sign-up saw a lapsed invite; the invitee then set a password (pendingInviteAt cleared).
        await upsertWithKnownPassword(db, { email, hash: "salt:hash", update: {}, create: { name: "Desk", role: "OPERATOR" } });
        const before = await db.user.findUniqueOrThrow({ where: { id: operator.id } });

        expect(await recheck(operator.id)).toBe(false);
        expect(await db.user.findUniqueOrThrow({ where: { id: operator.id } })).toEqual(before);
        expect(await db.locationOperator.count({ where: { userId: operator.id, isActive: true } })).toBe(1);
      });

      it("cancels an invite that is still live (QM-112): its link stops working", async () => {
        const email = address("recheck_live");
        const { operator } = await invited("a", "a1", email);

        expect(await recheck(operator.id)).toBe(true);
        expect(await db.user.findUnique({ where: { id: operator.id } })).toBeNull();
        expect(await liveLinks(operator.id)).toBe(0);
      });
    });

    it("never deletes an invite first sent long ago whose latest link still works", async () => {
      const email = address("old_but_live");
      const { operator } = await invited("a", "a1", email);
      // As production can hold it after re-invites sent before renewals: 5 days old, link 1 hour old.
      await db.user.update({ where: { id: operator.id }, data: { pendingInviteAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000) } });
      await db.passwordResetToken.updateMany({ where: { userId: operator.id }, data: { createdAt: new Date(Date.now() - 60 * 60 * 1000) } });

      while ((await sweepLapsedInvites(db)) > 0);
      expect(await db.user.findUnique({ where: { id: operator.id } })).not.toBeNull();
      expect(await listedAs("a1", email)).toBe("INVITE_PENDING");
      expect(outcome(await invite("b", "b1", email))).toBe("OPERATOR_AT_ANOTHER_CLINIC");
    });

    it("lets another clinic invite the address once the first invite has lapsed", async () => {
      const email = address("lapsed_other");
      const { operator } = await invited("a", "a1", email);
      expect(outcome(await invite("b", "b1", email))).toBe("OPERATOR_AT_ANOTHER_CLINIC");

      await age(operator.id, HOURS_72);
      const fresh = await invited("b", "b1", email);
      expect(fresh.outcome).toBe("INVITE_SENT");
      expect(fresh.operator.id).not.toBe(operator.id);
      expect((await db.user.findUniqueOrThrow({ where: { email } })).operatorOrganizationId).toBe(id("org_b"));
      expect(await listedAs("a1", email)).toBeNull();
      expect(await listedAs("b1", email)).toBe("INVITE_PENDING");
    });

    it("sweeps only lapsed invites: not a recent one, one with a working link, or an operator with a password", async () => {
      const lapsed = (await invited("a", "a1", address("sweep_lapsed"))).operator;
      const recent = (await invited("a", "a1", address("sweep_recent"))).operator;
      const ownLink = (await invited("a", "a1", address("sweep_own_link"))).operator;
      const active = (await invited("a", "a1", address("sweep_active"))).operator;
      await setPassword(lastToken());
      await age(lapsed.id, HOURS_72 + 1000);
      await age(ownLink.id, HOURS_72 + 1000);
      // A link that still works (here one asked for on forgot-password) keeps the invite.
      await db.passwordResetToken.create({
        data: { userId: ownLink.id, tokenHash: `own_sweep_${run}`, expiresAt: new Date(Date.now() + 60_000) },
      });

      // A real database may hold other lapsed invites; sweep until none is left.
      while ((await sweepLapsedInvites(db)) > 0);
      const left = await db.user.findMany({ where: { id: { in: [lapsed.id, recent.id, ownLink.id, active.id] } }, select: { id: true } });
      expect(left.map((u) => u.id).sort()).toEqual([recent.id, ownLink.id, active.id].sort());
      expect(await register(address("sweep_lapsed"))).toBe(202);
      expect(await confirmSignup()).toBe(200);
    });

    it("gives an unaccepted invite no forgot-password link, so a request can't keep it from lapsing", async () => {
      const email = address("forgot_pending");
      const { operator } = await invited("a", "a1", email);
      await db.user.update({ where: { id: operator.id }, data: { pendingInviteAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000) } });
      await db.passwordResetToken.updateMany({ where: { userId: operator.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      send.mockClear();

      const res = await forgotPasswordPost(
        new Request("http://localhost/api/v1/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        }),
      );
      expect(res.status).toBe(200);
      // Only the invite's own (expired) link: no new one.
      expect(await db.passwordResetToken.count({ where: { userId: operator.id } })).toBe(1);
      expect(send).not.toHaveBeenCalled();
      expect(await listedAs("a1", email)).toBeNull();
      while ((await sweepLapsedInvites(db)) > 0);
      expect(await db.user.findUnique({ where: { id: operator.id } })).toBeNull();
    });

    it("erases the address hash from refused invites older than the retention period, keeping the rest of the row", async () => {
      const row = (daysAgo: number) =>
        db.auditLog.create({
          data: {
            actorId: id("owner_b"),
            action: "OPERATOR_INVITE_REFUSED",
            entityType: "InviteAddress",
            entityId: inviteAddressHash(address(`old_${daysAgo}`)),
            metadata: { reason: "ROLE_CONFLICT", organizationId: id("org_b"), locationId: id("b1") },
            createdAt: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000),
          },
        });
      const old = await row(91);
      const young = await row(89);
      await eraseOldRefusedAddresses(db);
      expect((await db.auditLog.findUniqueOrThrow({ where: { id: old.id } })).entityId).toBe("erased");
      expect((await db.auditLog.findUniqueOrThrow({ where: { id: old.id } })).metadata).toEqual(old.metadata);
      expect((await db.auditLog.findUniqueOrThrow({ where: { id: young.id } })).entityId).toBe(young.entityId);
    });

    it("keeps a refused invite's address only as a hash, erased when that address's account is deleted", async () => {
      const visitor = await db.user.create({
        data: { id: id("refused_visitor"), name: "Visitor", email: address("refused_visitor"), passwordHash: "x", role: "USER" },
      });
      await recordInviteRefusal(db, {
        actorId: id("owner_a"),
        organizationId: id("org_a"),
        locationId: id("a1"),
        email: visitor.email,
        reason: "ROLE_CONFLICT",
      });
      const where = { action: "OPERATOR_INVITE_REFUSED", actorId: id("owner_a") };
      expect(await db.auditLog.findFirstOrThrow({ where })).toMatchObject({
        entityType: "InviteAddress",
        entityId: inviteAddressHash(visitor.email),
        metadata: { reason: "ROLE_CONFLICT", organizationId: id("org_a"), locationId: id("a1") },
      });

      await db.$transaction((tx) => deleteAccountData(tx, visitor.id));
      expect((await db.auditLog.findFirstOrThrow({ where })).entityId).toBe("erased");
    });
  });
});
