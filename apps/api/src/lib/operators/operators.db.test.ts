import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
import { POST as resetPasswordPost } from "@/app/api/v1/auth/reset-password/route";
import * as resendModule from "@/lib/email/resend";
import * as prismaModule from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { inviteOperator, listLocationOperators, removeOperator, type InviteResult } from "./operators";

/**
 * QM-67: operator invites and removals against a real Postgres. The row locks, the cascade when
 * an unused account is deleted, relation filters and what two requests at the same moment do
 * can't be shown with a mocked client. Runs only when TEST_DATABASE_URL names a migrated database
 * (CI sets it); the test adds and removes its own rows.
 */
const url = process.env.TEST_DATABASE_URL;

const run = `qm67${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const address = (name: string) => `${name}@${run}.example`;

describe.skipIf(!url)("operator management against Postgres (QM-67)", () => {
  let db: PrismaClient;
  let send: MockInstance<typeof resendModule.sendEmail>;

  const invite = (org: "a" | "b", location: string, email: string): Promise<InviteResult> =>
    inviteOperator(db, { actorId: id(`owner_${org}`), organizationId: id(`org_${org}`), locationId: id(location), name: "Desk", email });
  const remove = (org: "a" | "b", location: string, userId: string) =>
    removeOperator(db, { actorId: id(`owner_${org}`), locationId: id(location), userId });
  const outcome = (result: InviteResult) => (result.ok ? result.outcome : result.refusal.code);
  const invited = async (org: "a" | "b", location: string, email: string) => {
    const result = await invite(org, location, email);
    if (!result.ok) throw new Error(`invite refused: ${result.refusal.code}`);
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
  /** How one address is listed at a location; null when it isn't. The tests share the locations. */
  const listedAs = async (location: string, email: string) =>
    (await listLocationOperators(db, id(location))).find((o) => o.email === email)?.status ?? null;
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
    await db.auditLog.deleteMany({ where: { entityId: { startsWith: run } } });
    await db.user.deleteMany({ where: { email: { endsWith: `@${run}.example` } } });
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

    it("gives an unassigned operator to only one of two clinics", async () => {
      const email = address("free");
      await db.user.create({ data: { name: "Free", email, passwordHash: "x", role: "OPERATOR" } });
      const both = await Promise.all([invite("a", "a1", email), invite("b", "b1", email)]);
      expect(both.map(outcome).sort()).toEqual(["ASSIGNED", "OPERATOR_AT_ANOTHER_CLINIC"]);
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
});
