import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../../../generated/prisma/client";
import { POST as resetPasswordPost } from "./route";
import { deleteAccountData } from "@/lib/account/deleteAccount";
import { knownPassword, unknownPassword } from "@/lib/auth/accountPassword";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { issuePasswordToken } from "@/lib/auth/passwordToken";
import { confirmPendingSignup, createPendingSignup } from "@/lib/auth/pendingSignup";
import * as breachedPasswordModule from "@/lib/auth/breachedPassword";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { testDatabaseUrl } from "@/test/testDatabase";

/**
 * QM-219: a set-password link whose account is deleted, or replaced by a confirmed sign-up, while
 * the link is being spent. The route's database client runs on a pool that calls a hook right after
 * the first query that reads `PasswordResetToken` outside a transaction, so the other request's
 * change lands exactly between the route's read of the link and its use, every run. Runs when
 * TEST_DATABASE_URL names a migrated test database (CI sets it); the test adds and removes its rows.
 */
const url = testDatabaseUrl();

const run = `qm219${Date.now().toString(36)}`;
const address = (name: string) => `${name}@${run}.example`;
const SIGNUP_PASSWORD = "MyOwnPassword1";
const NEW_PASSWORD = "ResetPassword99";
const TTL_MS = 60 * 60_000;

it.runIf(!url && process.env.CI)("needs TEST_DATABASE_URL in CI", () => {
  expect.fail("TEST_DATABASE_URL is not set, so the reset-password race database tests did not run");
});

describe.skipIf(!url)("reset-password when the link's account changes meanwhile (QM-219)", () => {
  let db: PrismaClient;
  let pool: Pool;
  let routeDb: PrismaClient;
  /** Runs once, right after the route's next out-of-transaction read of `PasswordResetToken`. */
  let afterTokenRead: (() => Promise<unknown>) | null = null;

  beforeAll(() => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    pool = new Pool({ connectionString: url });
    // Prisma runs a query outside a transaction on the pool itself, and one inside a transaction
    // on a client checked out of it, so only the former reaches this wrapper.
    const query = pool.query.bind(pool) as (config: { text: string }) => Promise<unknown>;
    pool.query = (async (config: { text: string }) => {
      const result = await query(config);
      const hook = afterTokenRead;
      if (hook && config.text.includes('"PasswordResetToken"')) {
        afterTokenRead = null;
        await hook();
      }
      return result;
    }) as unknown as Pool["query"];
    routeDb = new PrismaClient({ adapter: new PrismaPg(pool) });
  });

  afterAll(async () => {
    await db.auditLog.deleteMany({ where: { entityId: { startsWith: run } } });
    const users = await db.user.findMany({ where: { email: { endsWith: `@${run}.example` } }, select: { id: true } });
    await db.auditLog.deleteMany({ where: { entityId: { in: users.map((u) => u.id) } } });
    await db.user.deleteMany({ where: { email: { endsWith: `@${run}.example` } } });
    await db.pendingSignup.deleteMany({ where: { email: { endsWith: `@${run}.example` } } });
    await routeDb.$disconnect();
    await pool.end();
    await db.$disconnect();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
    afterTokenRead = null;
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(routeDb);
    vi.spyOn(breachedPasswordModule, "isBreachedPassword").mockResolvedValue(false);
  });

  const resetPassword = (token: string) =>
    resetPasswordPost(
      new Request("http://localhost/api/v1/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, newPassword: NEW_PASSWORD }),
      }),
    );

  const expectInvalidLinkRefusal = async (response: Response) => {
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "INVALID_RESET_TOKEN", message: "Password reset token is invalid or expired" },
    });
  };

  it("sets the password when nothing changes the account meanwhile (the hook only watches)", async () => {
    const user = await db.user.create({
      data: { id: `${run}_steady`, name: "Steady", email: address("steady"), role: "USER", ...knownPassword("x") },
    });
    const token = await issuePasswordToken(db, user.id, TTL_MS);
    let hookRan = false;
    afterTokenRead = async () => {
      hookRan = true;
    };

    const response = await resetPassword(token);

    expect(response.status).toBe(200);
    expect(hookRan).toBe(true);
    const account = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(await verifyPassword(NEW_PASSWORD, account.passwordHash)).toBe(true);
  });

  it("refuses the link like an invalid one when its account is deleted right after the link is read", async () => {
    const user = await db.user.create({
      data: { id: `${run}_deleted`, name: "Leaving", email: address("deleted"), role: "USER", ...knownPassword("x") },
    });
    const token = await issuePasswordToken(db, user.id, TTL_MS);
    const consoleError = vi.spyOn(console, "error");
    let deletedByHook = false;
    afterTokenRead = async () => {
      await db.$transaction((tx) => deleteAccountData(tx, user.id));
      deletedByHook = true;
    };

    const response = await resetPassword(token);

    // The account was deleted in the gap, not before the request.
    expect(deletedByHook).toBe(true);
    await expectInvalidLinkRefusal(response);
    expect(consoleError).not.toHaveBeenCalled();
    expect(await db.user.findUnique({ where: { id: user.id } })).toBeNull();
  });

  it("refuses the link of an account marked deleted, and changes nothing on it", async () => {
    const user = await db.user.create({
      data: { id: `${run}_softdeleted`, name: "Gone", email: address("softdeleted"), role: "USER", ...knownPassword("x"), deletedAt: new Date() },
    });
    const token = await issuePasswordToken(db, user.id, TTL_MS);

    await expectInvalidLinkRefusal(await resetPassword(token));
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).passwordHash).toBe("x");
    expect(breachedPasswordModule.isBreachedPassword).not.toHaveBeenCalled();
  });

  it("refuses an invite's link, and leaves the new account alone, when a confirmed sign-up replaces the invite right after the link is read", async () => {
    const email = address("replaced");
    const invited = await db.user.create({
      data: { id: `${run}_invite`, name: "Desk", email, role: "OPERATOR", ...unknownPassword(new Date()) },
    });
    const inviteToken = await issuePasswordToken(db, invited.id, TTL_MS);
    const signupToken = await createPendingSignup(db, {
      name: "Asha",
      email,
      chosenPasswordHash: await hashPassword(SIGNUP_PASSWORD),
      role: "USER",
    });
    const consoleError = vi.spyOn(console, "error");
    let confirmed: Awaited<ReturnType<typeof confirmPendingSignup>> | null = null;
    afterTokenRead = async () => {
      confirmed = await confirmPendingSignup(db, signupToken, SIGNUP_PASSWORD);
    };

    const response = await resetPassword(inviteToken);

    // The sign-up was confirmed in the gap (the hook ran), not before the request.
    expect(confirmed).toMatchObject({ ok: true });
    await expectInvalidLinkRefusal(response);
    expect(consoleError).not.toHaveBeenCalled();
    // The address now belongs to the sign-up's account, with the sign-up's password: the invite's
    // link set nothing on it.
    const account = await db.user.findUniqueOrThrow({ where: { email } });
    expect(account.id).not.toBe(invited.id);
    expect(account.role).toBe("USER");
    expect(await verifyPassword(SIGNUP_PASSWORD, account.passwordHash)).toBe(true);
    expect(await verifyPassword(NEW_PASSWORD, account.passwordHash)).toBe(false);
  });
});
