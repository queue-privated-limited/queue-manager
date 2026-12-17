import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, test, vi, type MockInstance, type TestContext } from "vitest";
import type { InviteOperatorResponse, OperatorDto } from "@qm/shared";
import { signAccessToken } from "@/lib/auth/jwt";
import * as passwordModule from "@/lib/auth/password";
import { verifyPassword } from "@/lib/auth/password";
import { INVITE_LINK_HOURS } from "@/lib/email/operatorInvite";
import * as resendModule from "@/lib/email/resend";
import * as prismaModule from "@/lib/prisma";
import * as rateLimitModule from "@/lib/rate-limit";

// The real limiter, kept before any spy replaces the module's exports (QM-195).
const { checkRateLimit, refundRateLimit, resetRateLimiterForTests } = rateLimitModule;
import { deleteAccountData } from "@/lib/account/deleteAccount";
import { inviteAddressHash } from "@/lib/audit/inviteRefusal";
import { resetInviteSweepForTests } from "@/lib/operators/operators";
import { runAfterTasks } from "@/test/after-response";
import { createOperatorsDb } from "@/test/operatorsDb";
import * as invite_ from "./auth/invite-operator/route";
import * as forgot_ from "./auth/forgot-password/route";
import * as register_ from "./auth/register/route";
import * as resetPassword_ from "./auth/reset-password/route";
import * as verifyEmail_ from "./auth/verify-email/route";
import * as operator_ from "./locations/[id]/operators/[userId]/route";
import * as operators_ from "./locations/[id]/operators/route";
import * as staffLocations_ from "./queue/locations/route";
import * as reopen_ from "./queue/reopen/route";
import * as stream_ from "./queue/stream/route";

const HOUR_MS = 60 * 60 * 1000;
const START = new Date("2026-12-07T06:00:00.000Z");

/**
 * QM-195: vitest doesn't stop a test that times out; it starts the next one while the late test's
 * requests run on. Each test body runs with a signal that aborts when the test ends (passed,
 * failed or timed out), and work started from it, however late it runs, carries that signal, so
 * `whileTestRuns` refuses it before it can touch the next test's database, email spy or rate
 * limits. (A `test.extend` fixture can't carry it: the test body doesn't run in its async context.)
 * Hooks run outside any test body, so `whileTestRuns` lets their setup through.
 */
const testRun = new AsyncLocalStorage<AbortSignal>();
const it = (name: string, fn: (context: TestContext) => unknown, timeout?: number) =>
  test(
    name,
    (context) => {
      const ended = new AbortController();
      context.onTestFinished(() => ended.abort(new Error("This request outlived its test, which has ended")));
      return testRun.run(ended.signal, () => fn(context));
    },
    timeout,
  );
const whileTestRuns = () => testRun.getStore()?.throwIfAborted();
/** A route that refuses a request from a test that has ended, before any rate limit counts it. */
const guarded =
  <A extends unknown[], R>(route: (...args: A) => Promise<R>) =>
  (...args: A): Promise<R> => {
    whileTestRuns();
    return route(...args);
  };

const invitePost = guarded(invite_.POST);
const forgotPost = guarded(forgot_.POST);
const registerPost = guarded(register_.POST);
const resetPasswordPost = guarded(resetPassword_.POST);
const verifyEmailPost = guarded(verifyEmail_.POST);
const operatorDelete = guarded(operator_.DELETE);
const operatorsGet = guarded(operators_.GET);
const staffLocationsGet = guarded(staffLocations_.GET);
const reopenPost = guarded(reopen_.POST);
const streamGet = guarded(stream_.GET);

type Db = ReturnType<typeof createOperatorsDb>;
let state: Db;
let send: MockInstance<typeof resendModule.sendEmail>;

async function bearer(sub: string, role: "USER" | "OPERATOR" | "SERVICE_PROVIDER", organizationId?: string) {
  const { token } = await signAccessToken({ sub, email: `${sub}@clinic.example`, role, organizationId });
  return { Authorization: `Bearer ${token}` };
}
const owner = () => bearer("sp_1", "SERVICE_PROVIDER", "org_1");

async function invite(email: string, { locationId = "loc_1", headers }: { locationId?: string; headers?: Record<string, string> } = {}) {
  return invitePost(
    new Request("http://localhost/api/v1/auth/invite-operator", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(headers ?? (await owner())) },
      body: JSON.stringify({ locationId, name: "Front Desk", email }),
    }),
  );
}

async function list(locationId = "loc_1", headers?: Record<string, string>) {
  return operatorsGet(
    new Request(`http://localhost/api/v1/locations/${locationId}/operators`, { headers: headers ?? (await owner()) }),
    { params: Promise.resolve({ id: locationId }) },
  );
}

async function remove(userId: string, locationId = "loc_1", headers?: Record<string, string>) {
  return operatorDelete(
    new Request(`http://localhost/api/v1/locations/${locationId}/operators/${userId}`, {
      method: "DELETE",
      headers: headers ?? (await owner()),
    }),
    { params: Promise.resolve({ id: locationId, userId }) },
  );
}

const setPassword = (token: string, newPassword = "MyOwnPassword1") =>
  resetPasswordPost(
    new Request("http://localhost/api/v1/auth/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, newPassword }),
    }),
  );

/** The token in the n-th invite email (the only place it exists outside the database hash). */
function emailedToken(n = 0): string {
  const message = send.mock.calls[n]![0];
  const token = /reset-password\?token=([a-f0-9]+)&invite=1/.exec(message.text)?.[1];
  expect(token).toBeDefined();
  return token!;
}

const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

async function operators(locationId = "loc_1"): Promise<OperatorDto[]> {
  const res = await list(locationId);
  expect(res.status).toBe(200);
  return ((await res.json()) as { operators: OperatorDto[] }).operators;
}

// QM-67: a provider invites, lists and removes the operators of their own locations.
describe("operator management", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // Only the clock is faked, so password hashing and stream reads run normally.
    vi.useFakeTimers({ toFake: ["Date"], now: START });
    resetRateLimiterForTests();
    process.env.WEB_APP_URL = "https://app.example.com";
    state = createOperatorsDb();
    state.addLocation("loc_1", "org_1");
    state.addLocation("loc_2", "org_1");
    state.addLocation("loc_other", "org_2");
    // A request already under way when its test ended stops at its next database, email or rate
    // limit call.
    const db = state.db as unknown as ReturnType<typeof prismaModule.getPrisma>;
    vi.spyOn(prismaModule, "getPrisma").mockImplementation(() => (whileTestRuns(), db));
    send = vi.spyOn(resendModule, "sendEmail").mockImplementation(async () => (whileTestRuns(), { ok: true, id: "email_1" }));
    vi.spyOn(rateLimitModule, "checkRateLimit").mockImplementation((...args) => (whileTestRuns(), checkRateLimit(...args)));
    vi.spyOn(rateLimitModule, "refundRateLimit").mockImplementation((...args) => (whileTestRuns(), refundRateLimit(...args)));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("invite", () => {
    it("creates a pending operator and emails a set-password link, without revealing the token", async () => {
      const res = await invite("Desk@Clinic.example");
      expect(res.status).toBe(201);
      const raw = await res.text();
      const body = JSON.parse(raw) as InviteOperatorResponse;
      expect(body.outcome).toBe("INVITE_SENT");
      expect(body.operator).toMatchObject({ name: "Front Desk", email: "desk@clinic.example", status: "INVITE_PENDING" });

      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]![0].to).toBe("desk@clinic.example");
      expect(send.mock.calls[0]![0].text).toContain(`${INVITE_LINK_HOURS} hours`);
      const token = emailedToken();
      expect(raw).not.toContain(token);
      expect(raw).not.toContain("token");
      expect(raw).not.toContain("assword");

      const stored = state.tokens[0]!;
      expect(stored.tokenHash).not.toBe(token);
      expect(stored.expiresAt.getTime() - START.getTime()).toBe(72 * HOUR_MS);
      expect(state.links).toEqual([expect.objectContaining({ locationId: "loc_1", isActive: true })]);
      expect(state.audit).toEqual([
        expect.objectContaining({ actorId: "sp_1", action: "OPERATOR_INVITED", entityId: `loc_1:${body.operator.id}` }),
      ]);
    });

    it("lets the invitee set a password once; the link then stops working and the invite is no longer pending", async () => {
      await invite("desk@clinic.example");
      const token = emailedToken();

      expect((await setPassword(token)).status).toBe(200);
      const user = state.users.find((u) => u.email === "desk@clinic.example")!;
      expect(await verifyPassword("MyOwnPassword1", user.passwordHash)).toBe(true);
      expect(user.pendingInviteAt).toBeNull();
      expect((await operators())[0]!.status).toBe("ACTIVE");

      const again = await setPassword(token, "AnotherPassword2");
      expect(again.status).toBe(400);
      expect(await errorCode(again)).toBe("INVALID_RESET_TOKEN");
      expect(await verifyPassword("MyOwnPassword1", user.passwordHash)).toBe(true);
    });

    it("keeps the link valid for 72 hours and refuses it after that", async () => {
      await invite("desk@clinic.example");
      const token = emailedToken();

      vi.setSystemTime(START.getTime() + 72 * HOUR_MS);
      // QM-104: the invite has lapsed with its link, so the clinic no longer lists it.
      expect(await operators()).toEqual([]);
      const late = await setPassword(token);
      expect(late.status).toBe(400);
      expect(await errorCode(late)).toBe("INVALID_RESET_TOKEN");

      vi.setSystemTime(START.getTime() + 72 * HOUR_MS - 1000);
      expect((await operators())[0]!.status).toBe("INVITE_PENDING");
      expect((await setPassword(token)).status).toBe(200);
    });

    it("sends a fresh link on re-invite and makes the old one useless", async () => {
      await invite("desk@clinic.example");
      const first = emailedToken(0);
      vi.setSystemTime(START.getTime() + 100 * HOUR_MS);

      // QM-185, QM-195: an invite hashes no password.
      const hashes = vi.spyOn(passwordModule, "hashPassword");
      const res = await invite("desk@clinic.example");
      expect(hashes).not.toHaveBeenCalled();
      expect(res.status).toBe(201);
      expect(((await res.json()) as InviteOperatorResponse).outcome).toBe("INVITE_SENT");
      const second = emailedToken(1);
      expect(second).not.toBe(first);
      expect(state.users).toHaveLength(1);
      expect((await operators())[0]!.status).toBe("INVITE_PENDING");

      // Also while the first link has not expired yet.
      vi.setSystemTime(START.getTime() + 101 * HOUR_MS);
      await invite("desk@clinic.example");
      const third = emailedToken(2);
      expect((await setPassword(first)).status).toBe(400);
      expect((await setPassword(second)).status).toBe(400);
      expect((await setPassword(third)).status).toBe(200);
    });

    it("assigns an operator of the same provider to another location without a new link or a password change", async () => {
      await invite("desk@clinic.example");
      await setPassword(emailedToken());
      const user = state.users[0]!;
      const hashBefore = user.passwordHash;

      const res = await invite("desk@clinic.example", { locationId: "loc_2" });
      expect(res.status).toBe(201);
      expect(((await res.json()) as InviteOperatorResponse).outcome).toBe("ASSIGNED");
      expect(send).toHaveBeenCalledTimes(1);
      expect(user.passwordHash).toBe(hashBefore);
      expect((await operators("loc_2")).map((o) => o.email)).toEqual(["desk@clinic.example"]);

      const duplicate = await invite("desk@clinic.example", { locationId: "loc_2" });
      expect(duplicate.status).toBe(409);
      expect(await errorCode(duplicate)).toBe("ALREADY_OPERATOR");
    });

    it("refuses a visitor or clinic owner address and leaves the account untouched", async () => {
      const visitor = state.addUser("visitor@example.com", "USER");
      const otherOwner = state.addUser("owner@other.example", "SERVICE_PROVIDER");
      for (const account of [visitor, otherOwner]) {
        const res = await invite(account.email);
        expect(res.status).toBe(409);
        expect(await errorCode(res)).toBe("ROLE_CONFLICT");
        expect(account.role).not.toBe("OPERATOR");
        expect(account.passwordHash).toBe("x:y");
      }
      expect(state.links).toHaveLength(0);
      expect(state.tokens).toHaveLength(0);
      expect(send).not.toHaveBeenCalled();
    });

    // An operator account belongs to the organization that invited it. Who that is never
    // depends on a link being active or a location still existing.
    describe("an operator account that belongs to another provider", () => {
      const refusedForUs = async (email: string) => {
        const res = await invite(email);
        expect(res.status).toBe(409);
        expect(await errorCode(res)).toBe("OPERATOR_AT_ANOTHER_CLINIC");
        expect(state.links.filter((l) => l.locationId === "loc_1")).toHaveLength(0);
        expect(state.tokens).toHaveLength(0);
        expect(send).not.toHaveBeenCalled();
      };

      it("is refused while they work there", async () => {
        const theirs = state.addUser("desk@other.example", "OPERATOR", "org_2");
        state.addLink("loc_other", theirs.id);
        await refusedForUs(theirs.email);
      });

      it("is refused after that provider removed them (their only link is inactive)", async () => {
        const theirs = state.addUser("desk@other.example", "OPERATOR", "org_2");
        state.addLink("loc_other", theirs.id, false);
        await refusedForUs(theirs.email);
      });

      it("is refused after that provider's location was deleted", async () => {
        const theirs = state.addUser("desk@other.example", "OPERATOR", "org_2");
        state.addLink("loc_other", theirs.id);
        state.locations.find((l) => l.id === "loc_other")!.deletedAt = new Date();
        await refusedForUs(theirs.email);
      });

      it("is refused when it has no assignment left at all", async () => {
        const theirs = state.addUser("desk@other.example", "OPERATOR", "org_2");
        await refusedForUs(theirs.email);
      });

      it("can still be assigned by the provider it belongs to, with no assignment left", async () => {
        const ours = state.addUser("desk@clinic.example", "OPERATOR", "org_1");
        const res = await invite(ours.email);
        expect(res.status).toBe(201);
        expect(((await res.json()) as InviteOperatorResponse).outcome).toBe("ASSIGNED");
      });
    });

    it("records the inviting provider as the owner of a new operator account", async () => {
      await invite("desk@clinic.example");
      expect(state.users[0]!.operatorOrganizationId).toBe("org_1");
    });

    // Accounts from before ownership was recorded: every assignment they ever had decides.
    describe("an operator account with no recorded owner", () => {
      it("belongs to the one provider all its assignments are with, deleted locations and removals included", async () => {
        const legacy = state.addUser("legacy@other.example", "OPERATOR");
        state.addLink("loc_other", legacy.id, false);
        state.locations.find((l) => l.id === "loc_other")!.deletedAt = new Date();

        const res = await invite(legacy.email);
        expect(res.status).toBe(409);
        expect(await errorCode(res)).toBe("OPERATOR_AT_ANOTHER_CLINIC");
      });

      it("is adopted by its own provider on the next invite", async () => {
        const legacy = state.addUser("legacy@clinic.example", "OPERATOR");
        state.addLink("loc_2", legacy.id, false);

        const res = await invite(legacy.email);
        expect(res.status).toBe(201);
        expect(legacy.operatorOrganizationId).toBe("org_1");
      });

      it("answers 409 when the account was replaced by another between the first look and the lock", async () => {
        await invite("desk@clinic.example");
        vi.spyOn(state.db, "$queryRaw").mockImplementationOnce(async () => {
          // Removed (deleted, never having set a password) and invited again by someone else.
          state.users.splice(0, 1, { ...state.users[0]!, id: "usr_replacement", operatorOrganizationId: "org_2" });
          return [];
        });
        const res = await invite("desk@clinic.example");
        expect(res.status).toBe(409);
        expect(await errorCode(res)).toBe("INVITE_IN_PROGRESS");
        expect(send).toHaveBeenCalledTimes(1);
      });

      it("is refused for everyone when it has no assignment, or assignments with several providers", async () => {
        const orphan = state.addUser("orphan@clinic.example", "OPERATOR");
        const shared = state.addUser("shared@clinic.example", "OPERATOR");
        state.addLink("loc_2", shared.id);
        state.addLink("loc_other", shared.id);

        for (const account of [orphan, shared]) {
          const res = await invite(account.email);
          expect(res.status).toBe(409);
          expect(await errorCode(res)).toBe("OPERATOR_AT_ANOTHER_CLINIC");
          expect(account.operatorOrganizationId).toBeNull();
        }
      });
    });

    it("refuses a deactivated account", async () => {
      state.addUser("gone@clinic.example", "OPERATOR").deletedAt = new Date();
      const res = await invite("gone@clinic.example");
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("ACCOUNT_DELETED");
    });

    it("decides from the account as it is inside the transaction, not as first read", async () => {
      await invite("desk@clinic.example");
      const user = state.users[0]!;
      // The invitee sets their password just as the owner re-invites: by the time the invite
      // holds the account's lock, the invite is no longer pending.
      vi.spyOn(state.db, "$queryRaw").mockImplementationOnce(async () => {
        user.pendingInviteAt = null;
        return [];
      });

      const res = await invite("desk@clinic.example");
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("ALREADY_OPERATOR");
      expect(send).toHaveBeenCalledTimes(1);
      expect(state.tokens).toHaveLength(1);
    });

    it("answers 409 when another invite creates the same new account first", async () => {
      vi.spyOn(state.db.user, "create").mockRejectedValueOnce(Object.assign(new Error("unique"), { code: "P2002" }));
      const res = await invite("desk@clinic.example");
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("INVITE_IN_PROGRESS");
      expect(send).not.toHaveBeenCalled();
    });

    it("keeps nothing and sends nothing when the invite can't be recorded", async () => {
      vi.spyOn(state.db.auditLog, "create").mockRejectedValueOnce(new Error("db down"));
      await expect(invite("desk@clinic.example")).rejects.toThrow("db down");
      expect(state.users).toHaveLength(0);
      expect(state.links).toHaveLength(0);
      expect(state.tokens).toHaveLength(0);
      expect(send).not.toHaveBeenCalled();
    });

    it("adds the operator, says the email wasn't sent, and leaves no working link behind", async () => {
      send.mockResolvedValueOnce({ ok: false, error: "EMAIL_PROVIDER_HTTP_500" });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const res = await invite("desk@clinic.example");
      expect(res.status).toBe(201);
      const body = (await res.json()) as InviteOperatorResponse;
      expect(body.outcome).toBe("INVITE_NOT_SENT");
      expect(body.operator.status).toBe("INVITE_EXPIRED");
      expect((await operators())[0]!.status).toBe("INVITE_EXPIRED");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("EMAIL_PROVIDER_HTTP_500"));
      const unsent = emailedToken(0);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(unsent);
      expect((await setPassword(unsent)).status).toBe(400);

      // Sending a new link works once email does.
      const retry = await invite("desk@clinic.example");
      expect(((await retry.json()) as InviteOperatorResponse).outcome).toBe("INVITE_SENT");
      expect((await setPassword(emailedToken(1))).status).toBe(200);
    });

    it("retires only the link it issued when the email can't be sent", async () => {
      await invite("desk@clinic.example");
      const user = state.users[0]!;
      // A link the invitee asks for themselves while the failing send is in flight.
      send.mockImplementationOnce(async () => {
        await state.db.passwordResetToken.create({ data: { userId: user.id, tokenHash: "their-own-link", expiresAt: new Date(Date.now() + HOUR_MS) } });
        return { ok: false, error: "EMAIL_PROVIDER_HTTP_500" };
      });
      vi.spyOn(console, "warn").mockImplementation(() => undefined);

      const res = await invite("desk@clinic.example");
      expect(((await res.json()) as InviteOperatorResponse).outcome).toBe("INVITE_NOT_SENT");
      expect(state.tokens.find((t) => t.tokenHash === "their-own-link")!.usedAt).toBeNull();
      expect(state.tokens.filter((t) => t.usedAt === null)).toHaveLength(1);
    });

    it("stops one owner's invites past 30 an hour, whatever the addresses", async () => {
      // QM-195: 30 new accounts, and no password hash for any of them. Each hashed a throwaway
      // password (scrypt, about 50 ms, far more under load), so this test was 30 hashes long and
      // passed vitest's 5 s limit on a loaded machine.
      const hashes = vi.spyOn(passwordModule, "hashPassword");
      // From a different IP each time, so the per-IP limit is not what stops it.
      const from = async (i: number) => ({ ...(await owner()), "CF-Connecting-IP": `203.0.113.${i}` });
      for (let i = 0; i < 30; i += 1) {
        expect((await invite(`desk${i}@clinic.example`, { headers: await from(i) })).status).toBe(201);
      }
      const res = await invite("desk30@clinic.example", { headers: await from(30) });
      expect(res.status).toBe(429);
      expect(state.users).toHaveLength(30);
      expect(state.audit.at(-1)).toMatchObject({ actorId: "sp_1", action: "OPERATOR_INVITE_REFUSED", metadata: { reason: "RATE_LIMITED_OWNER" } });
      expect(hashes).not.toHaveBeenCalled();
    });

    it("stops a fifth-plus invite to one address within the hour", async () => {
      for (let i = 0; i < 5; i += 1) expect((await invite("desk@clinic.example")).status).toBe(201);
      const res = await invite("desk@clinic.example");
      expect(res.status).toBe(429);
      expect(send).toHaveBeenCalledTimes(5);
    });
  });

  // QM-104: an invite nobody accepted must not hold an address, and refused invites are audited.
  describe("unaccepted invites", () => {
    const email = "desk@clinic.example";
    const otherOwner = () => bearer("sp_2", "SERVICE_PROVIDER", "org_2");
    const register = (address: string) =>
      registerPost(
        new Request("http://localhost/api/v1/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Asha", email: address, password: "MyOwnPassword1", role: "USER", phone: "+919876543210" }),
        }),
      );
    /** QM-112: the token in the latest sign-up confirmation email (the only place it exists). */
    const signupToken = () => {
      const message = [...send.mock.calls].reverse().find(([m]) => m.text.includes("/verify-email?token="))?.[0];
      const token = message && /verify-email\?token=([a-f0-9]+)/.exec(message.text)?.[1];
      expect(token).toBeDefined();
      return token!;
    };
    const confirmSignup = (token = signupToken()) =>
      verifyEmailPost(
        new Request("http://localhost/api/v1/auth/verify-email", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, password: "MyOwnPassword1" }),
        }),
      );
    const later = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));
    const refusals = () => state.audit.filter((row) => row.action === "OPERATOR_INVITE_REFUSED");

    beforeEach(() => {
      resetInviteSweepForTests();
    });

    it("drops an invite not accepted within 72 hours: off the list, deleted by the next sweep, and the address registers", async () => {
      await invite(email);
      const invitedId = state.users[0]!.id;
      await runAfterTasks(); // the sweep the invite started finds nothing to do yet
      expect(state.users).toHaveLength(1);

      later(72 * HOUR_MS - 1);
      expect((await operators()).map((o) => o.status)).toEqual(["INVITE_PENDING"]);
      later(1);
      expect(await operators()).toEqual([]);

      await runAfterTasks();
      expect(state.users).toEqual([]);
      expect(state.links).toEqual([]);
      expect(state.tokens).toEqual([]);
      expect(state.audit).toEqual([
        expect.objectContaining({ action: "OPERATOR_INVITED", metadata: null }),
        expect.objectContaining({
          actorId: null,
          action: "OPERATOR_INVITE_CANCELLED",
          entityId: invitedId,
          metadata: { reason: "LAPSED", organizationId: "org_1" },
        }),
        expect.objectContaining({ action: "ACCOUNT_DELETED", entityId: invitedId }),
      ]);
      expect(JSON.stringify(state.audit)).not.toContain(email);

      expect((await register(email)).status).toBe(202);
      expect((await confirmSignup()).status).toBe(200);
      expect(state.users).toEqual([expect.objectContaining({ email, role: "USER" })]);
    });

    it("counts the 72 hours from the latest invite", async () => {
      await invite(email);
      await runAfterTasks();
      later(48 * HOUR_MS);
      await invite(email);
      // Each sweep is run before the next is scheduled: the stand-in database has no isolation.
      await runAfterTasks();
      later(48 * HOUR_MS);
      expect((await operators()).map((o) => o.status)).toEqual(["INVITE_PENDING"]);
      await runAfterTasks();

      later(24 * HOUR_MS);
      expect(await operators()).toEqual([]);
      await runAfterTasks();
      expect(state.users).toEqual([]);
      expect(state.tokens).toEqual([]);
    });

    it("keeps an invite first sent long ago while its latest link still works (re-sent before renewals existed)", async () => {
      await invite(email);
      await runAfterTasks();
      const user = state.users[0]!;
      // As production can hold it: pendingInviteAt from the first invite 5 days ago, and a link
      // issued by a re-invite an hour ago that still works.
      user.pendingInviteAt = new Date(Date.now() - 5 * 24 * HOUR_MS);
      state.tokens[0]!.usedAt = new Date();
      state.tokens.push({ id: "prt_resent", userId: user.id, tokenHash: "resent", expiresAt: new Date(Date.now() + 71 * HOUR_MS), usedAt: null });

      later(11 * 60_000);
      expect((await operators()).map((o) => o.status)).toEqual(["INVITE_PENDING"]);
      await runAfterTasks();
      expect(state.users).toEqual([user]);
      // QM-112: an unconfirmed sign-up changes nothing; the invite stays until a sign-up is confirmed.
      expect((await register(email)).status).toBe(202);
      expect(state.users).toEqual([user]);
      expect(state.links).toHaveLength(1);
    });

    it("keeps the refused-invite trail when an invite is cancelled, and erases old address hashes after 90 days", async () => {
      const visitor = state.addUser("visitor@example.com", "USER");
      await invite(visitor.email);
      // A refusal row for an address that later gets an invite, which then lapses.
      await invite(email, { locationId: "loc_other" });
      await invite(email);
      await runAfterTasks();
      later(72 * HOUR_MS);
      await operators();
      await runAfterTasks();
      expect(state.users.map((u) => u.email)).toEqual([visitor.email]);
      expect(refusals().map((r) => r.entityId)).toEqual([inviteAddressHash(visitor.email), inviteAddressHash(email)]);

      refusals()[0]!.createdAt = new Date(Date.now() - 91 * 24 * HOUR_MS);
      refusals()[1]!.createdAt = new Date(Date.now() - 89 * 24 * HOUR_MS);
      resetInviteSweepForTests();
      await operators();
      await runAfterTasks();
      expect(refusals().map((r) => r.entityId)).toEqual(["erased", inviteAddressHash(email)]);
      expect(refusals()[0]!.metadata).toEqual({ reason: "ROLE_CONFLICT", organizationId: "org_1", locationId: "loc_1" });
    });

    it("answers a refused invite the same when its audit row can't be written", async () => {
      state.addUser("visitor@example.com", "USER");
      vi.spyOn(state.db.auditLog, "create").mockRejectedValueOnce(new Error("database unavailable"));
      const res = await invite("visitor@example.com");
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("ROLE_CONFLICT");
    });

    // QM-112: only the address's owner can confirm a sign-up, so a confirmed one may take the
    // address from an invite that could still be accepted (QM-104 had to wait for it to lapse).
    it("lets a confirmed sign-up cancel a live invite to its address, audited; an unconfirmed one changes nothing", async () => {
      await invite(email);
      const token = emailedToken();
      const invitedId = state.users[0]!.id;

      expect((await register(email)).status).toBe(202);
      expect(state.users.map((u) => u.id)).toEqual([invitedId]);
      expect((await operators()).map((o) => o.status)).toEqual(["INVITE_PENDING"]);

      later(HOUR_MS); // well within the invite's 72 hours
      expect((await confirmSignup()).status).toBe(200);
      expect(state.users).toEqual([
        expect.objectContaining({ email, role: "USER", pendingInviteAt: null, emailVerifiedAt: new Date(Date.now()) }),
      ]);
      expect(state.users[0]!.id).not.toBe(invitedId);
      expect(state.links).toEqual([]);
      expect((await setPassword(token)).status).toBe(400);
      expect(await operators()).toEqual([]);
      expect(state.audit).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "OPERATOR_INVITE_CANCELLED",
            entityId: invitedId,
            metadata: { reason: "ADDRESS_REGISTERED", organizationId: "org_1" },
          }),
          expect.objectContaining({ action: "ACCOUNT_DELETED", entityId: invitedId }),
        ]),
      );
      expect(JSON.stringify(state.audit)).not.toContain(email);
    });

    it("lets an invite take an address whose sign-up is unconfirmed, and the sign-up's confirmation then cancel the invite", async () => {
      expect((await register(email)).status).toBe(202);
      const token = signupToken();
      expect((await invite(email)).status).toBe(201);
      expect((await operators()).map((o) => o.status)).toEqual(["INVITE_PENDING"]);

      expect((await confirmSignup(token)).status).toBe(200);
      expect(state.users).toEqual([expect.objectContaining({ email, role: "USER" })]);
      expect(await operators()).toEqual([]);
    });

    it("never lets a confirmed sign-up take an address whose invitee set a password first", async () => {
      expect((await register(email)).status).toBe(202);
      const token = signupToken();
      await invite(email);
      expect((await setPassword(emailedToken(1))).status).toBe(200);
      const operator = { ...state.users[0]! };

      const res = await confirmSignup(token);
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("EMAIL_EXISTS");
      expect(state.users).toEqual([operator]);
      expect(operator.emailVerifiedAt).toEqual(new Date(Date.now())); // accepting the invite confirmed it
    });

    /** Clinic n (1 is the default owner) inviting or removing at its own location, from its own IP. */
    const clinic = (n: number) => {
      if (n > 1 && !state.locations.some((l) => l.id === `loc_c${n}`)) state.addLocation(`loc_c${n}`, `org_c${n}`);
      const locationId = n === 1 ? "loc_1" : `loc_c${n}`;
      const headers = async () => ({
        ...(n === 1 ? await owner() : await bearer(`sp_c${n}`, "SERVICE_PROVIDER", `org_c${n}`)),
        "CF-Connecting-IP": `203.0.113.${n}`,
      });
      return {
        invite: async (address: string) => invite(address, { locationId, headers: await headers() }),
        remove: async (userId: string) => remove(userId, locationId, await headers()),
      };
    };

    it("refuses the 21st emailed invite to one address in an hour across clinics, each clinic within its own 5", async () => {
      for (const n of [1, 2, 3, 4]) {
        for (let i = 0; i < 5; i += 1) {
          const res = await clinic(n).invite(email);
          expect(((await res.json()) as InviteOperatorResponse).outcome).toBe("INVITE_SENT");
        }
        // Removing the unused invite frees the address for the next clinic.
        expect((await clinic(n).remove(state.users[0]!.id)).status).toBe(200);
      }
      expect(send).toHaveBeenCalledTimes(20);

      const res = await clinic(5).invite(email);
      expect(res.status).toBe(429);
      expect(await errorCode(res)).toBe("RATE_LIMITED");
      expect(send).toHaveBeenCalledTimes(20);
      expect(refusals().at(-1)).toMatchObject({
        actorId: "sp_c5",
        entityId: inviteAddressHash(email),
        metadata: { reason: "RATE_LIMITED_ADDRESS_ALL_CLINICS", organizationId: "org_c5", locationId: "loc_c5" },
      });
    });

    it("doesn't count refused invites against the address limits: 25 refusals don't stop a sixth clinic's real invite", async () => {
      // QM-185, QM-195: no password hash (scrypt, about 50 ms, far more on a loaded machine), not
      // even for the two invites that create an account. Hashing for each invite made this test 27
      // hashes long, and under load it passed vitest's 5 s limit.
      const hashes = vi.spyOn(passwordModule, "hashPassword");
      expect((await clinic(1).invite(email)).status).toBe(201);
      // Five other clinics try the address clinic 1's invite holds, five times each.
      for (const n of [2, 3, 4, 5, 6]) {
        for (let i = 0; i < 5; i += 1) expect(await errorCode(await clinic(n).invite(email))).toBe("OPERATOR_AT_ANOTHER_CLINIC");
      }
      expect(refusals()).toHaveLength(25);

      expect((await clinic(1).remove(state.users[0]!.id)).status).toBe(200);
      const res = await clinic(6).invite(email);
      expect(res.status).toBe(201);
      expect(((await res.json()) as InviteOperatorResponse).outcome).toBe("INVITE_SENT");
      expect(hashes).not.toHaveBeenCalled();
    });

    it("doesn't count an invite that sent no email (assigned, or the email failed)", async () => {
      const ours = state.addUser("older@clinic.example", "OPERATOR", "org_1");
      state.addLocation("loc_3", "org_1");
      state.addLocation("loc_4", "org_1");
      state.addLocation("loc_5", "org_1");
      state.addLocation("loc_6", "org_1");
      for (const loc of ["loc_1", "loc_2", "loc_3", "loc_4", "loc_5", "loc_6"]) {
        const res = await invite(ours.email, { locationId: loc });
        expect(((await res.json()) as InviteOperatorResponse).outcome).toBe("ASSIGNED");
      }
      send.mockResolvedValue({ ok: false, error: "EMAIL_PROVIDER_HTTP_500" });
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      for (let i = 0; i < 6; i += 1) {
        const res = await invite(email);
        expect(((await res.json()) as InviteOperatorResponse).outcome).toBe("INVITE_NOT_SENT");
      }
    });

    describe("forgot-password for an invite nobody accepted", () => {
      const forgot = (address: string) =>
        forgotPost(
          new Request("http://localhost/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: address }),
          }),
        );

      it("gives the generic answer and issues no link and no email", async () => {
        const visitor = state.addUser("visitor@example.com", "USER");
        await invite(email);
        send.mockClear();

        const pending = await forgot(email);
        const real = await forgot(visitor.email);
        expect(pending.status).toBe(200);
        expect(await pending.json()).toEqual(await real.json());
        expect(state.tokens.filter((t) => t.userId === state.users.find((u) => u.email === email)!.id)).toHaveLength(1);
        expect(state.tokens.filter((t) => t.userId === visitor.id)).toHaveLength(1);
        await new Promise((r) => setTimeout(r, 0));
        expect(send.mock.calls.map(([m]) => m.to)).toEqual([visitor.email]);
      });

      it("can't keep an invite alive: one 4 days old with a forgot-password request today has lapsed", async () => {
        await invite(email);
        await runAfterTasks();
        later(96 * HOUR_MS);
        expect((await forgot(email)).status).toBe(200);
        expect(await operators()).toEqual([]);
        await runAfterTasks();
        expect(state.users).toEqual([]);
      });
    });

    it("never lets sign-up take over an operator who set a password", async () => {
      await invite(email);
      expect((await setPassword(emailedToken())).status).toBe(200);
      const ours = state.addUser("older@clinic.example", "OPERATOR", "org_1");

      for (const address of [email, ours.email]) {
        const res = await register(address);
        expect(res.status).toBe(409);
        expect(await errorCode(res)).toBe("EMAIL_EXISTS");
      }
      const operator = state.users.find((u) => u.email === email)!;
      expect(await verifyPassword("MyOwnPassword1", operator.passwordHash)).toBe(true);
      expect(operator.role).toBe("OPERATOR");
      expect(state.links).toHaveLength(1);
    });

    it("lets another clinic invite the address once the first clinic's invite has lapsed, not before", async () => {
      await invite(email);
      const firstId = state.users[0]!.id;
      const fromOther = async () => invite(email, { locationId: "loc_other", headers: await otherOwner() });

      const early = await fromOther();
      expect(early.status).toBe(409);
      expect(await errorCode(early)).toBe("OPERATOR_AT_ANOTHER_CLINIC");

      later(72 * HOUR_MS);
      // QM-195: the replacement account's password is no hash, so one transaction cancels the
      // lapsed invite and creates it.
      const hashes = vi.spyOn(passwordModule, "hashPassword");
      const transactions = vi.spyOn(state.db, "$transaction");
      const res = await fromOther();
      expect(hashes).not.toHaveBeenCalled();
      expect(transactions).toHaveBeenCalledTimes(1);
      expect(res.status).toBe(201);
      expect(((await res.json()) as InviteOperatorResponse).outcome).toBe("INVITE_SENT");
      expect(state.users).toEqual([expect.objectContaining({ email, operatorOrganizationId: "org_2" })]);
      expect(state.users[0]!.id).not.toBe(firstId);
      expect(state.links).toEqual([expect.objectContaining({ locationId: "loc_other", userId: state.users[0]!.id })]);
      expect(state.audit).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ action: "OPERATOR_INVITE_CANCELLED", entityId: firstId, metadata: { reason: "LAPSED", organizationId: "org_1" } }),
        ]),
      );
    });

    it("keeps one clinic's invites to an address from using up another clinic's allowance", async () => {
      for (let i = 0; i < 5; i += 1) expect((await clinic(1).invite(email)).status).toBe(201);
      expect((await clinic(1).invite(email)).status).toBe(429);

      // Clinic 2's own 5 are untouched: it gets the real answer, not 429.
      for (let i = 0; i < 6; i += 1) expect(await errorCode(await clinic(2).invite(email))).toBe("OPERATOR_AT_ANOTHER_CLINIC");
    });

    it("audits every refused invite with who tried, the clinic, the location and why, and never the address", async () => {
      const visitor = state.addUser("visitor@example.com", "USER");
      expect((await invite(visitor.email)).status).toBe(409);
      expect((await invite("x@clinic.example", { locationId: "loc_other" })).status).toBe(404); // QM-130
      expect((await invite("y@clinic.example", { locationId: "loc_missing" })).status).toBe(404);
      for (let i = 0; i < 5; i += 1) expect((await invite(email)).status).toBe(201);
      expect((await invite(email)).status).toBe(429);

      const refused = (address: string, reason: string, locationId = "loc_1") => ({
        actorId: "sp_1",
        action: "OPERATOR_INVITE_REFUSED",
        entityType: "InviteAddress",
        entityId: inviteAddressHash(address),
        metadata: { reason, organizationId: "org_1", locationId },
      });
      expect(refusals()).toEqual([
        refused(visitor.email, "ROLE_CONFLICT"),
        refused("x@clinic.example", "FORBIDDEN", "loc_other"),
        refused("y@clinic.example", "LOCATION_NOT_FOUND", "loc_missing"),
        refused(email, "RATE_LIMITED_ADDRESS"),
      ]);
      expect(JSON.stringify(refusals())).not.toContain("@");
      expect(inviteAddressHash(" Visitor@Example.com")).toBe(inviteAddressHash(visitor.email));
    });

    it("erases the address's hash from refused invites when its account is deleted", async () => {
      const visitor = state.addUser("visitor@example.com", "USER");
      const bystander = state.addUser("other@example.com", "USER");
      await invite(visitor.email);
      await invite(bystander.email);

      await state.db.$transaction((tx) => deleteAccountData(tx as never, visitor.id));
      expect(refusals().map((row) => row.entityId)).toEqual(["erased", inviteAddressHash(bystander.email)]);
      expect(refusals()[0]!.metadata).toEqual({ reason: "ROLE_CONFLICT", organizationId: "org_1", locationId: "loc_1" });
    });
  });

  describe("only the owning provider manages operators", () => {
    it("returns 401 without a token, 403 for operators and visitors, and 404 for other providers", async () => {
      await invite("desk@clinic.example");
      const operatorId = state.users[0]!.id;
      const otherRoles = [await bearer(operatorId, "OPERATOR"), await bearer("u_1", "USER")];
      for (const headers of otherRoles) {
        expect((await invite("new@clinic.example", { headers })).status).toBe(403);
        expect((await list("loc_1", headers)).status).toBe(403);
        expect((await remove(operatorId, "loc_1", headers)).status).toBe(403);
      }
      // QM-130: another provider's location answers like one that doesn't exist.
      const otherProviders = [await bearer("sp_2", "SERVICE_PROVIDER", "org_2"), await bearer("sp_3", "SERVICE_PROVIDER")];
      for (const headers of otherProviders) {
        expect(await errorCode(await invite("new@clinic.example", { headers }))).toBe("LOCATION_NOT_FOUND");
        expect(await errorCode(await list("loc_1", headers))).toBe("LOCATION_NOT_FOUND");
        expect(await errorCode(await remove(operatorId, "loc_1", headers))).toBe("LOCATION_NOT_FOUND");
      }
      expect((await invite("new@clinic.example", { headers: {} })).status).toBe(401);
      expect((await list("loc_1", {})).status).toBe(401);
      expect((await remove(operatorId, "loc_1", {})).status).toBe(401);

      expect(state.links).toEqual([expect.objectContaining({ userId: operatorId, isActive: true })]);
      expect(state.users).toHaveLength(1);
    });

    it("returns 404 for a location that does not exist", async () => {
      expect((await list("loc_missing")).status).toBe(404);
      expect((await invite("desk@clinic.example", { locationId: "loc_missing" })).status).toBe(404);
      expect((await remove("usr_1", "loc_missing")).status).toBe(404);
    });
  });

  // Defence in depth: an assignment row alone never opens another clinic's queue.
  describe("a stray assignment at another provider's location", () => {
    const canSee = async (userId: string, locationId: string) =>
      (
        await streamGet(
          new Request(`http://localhost/api/v1/queue/stream?locationId=${locationId}`, {
            headers: await bearer(userId, "OPERATOR"),
            signal: AbortSignal.abort(),
          }),
        )
      ).status === 200;
    const listed = async (userId: string) =>
      ((await (await staffLocationsGet(new Request("http://localhost/api/v1/queue/locations", { headers: await bearer(userId, "OPERATOR") }))).json()) as {
        locations: Array<{ id: string }>;
      }).locations.map((l) => l.id);

    it("gives an operator no access there, while their own clinic's location still works", async () => {
      const ours = state.addUser("desk@clinic.example", "OPERATOR", "org_1");
      state.addLink("loc_1", ours.id);
      state.addLink("loc_other", ours.id);

      expect(await canSee(ours.id, "loc_1")).toBe(true);
      expect(await canSee(ours.id, "loc_other")).toBe(false);
      expect(await listed(ours.id)).toEqual(["loc_1"]);
    });

    it("still works for an older account whose owner was never recorded", async () => {
      const legacy = state.addUser("legacy@clinic.example", "OPERATOR");
      state.addLink("loc_other", legacy.id);
      expect(await canSee(legacy.id, "loc_other")).toBe(true);
      expect(await listed(legacy.id)).toEqual(["loc_other"]);
    });
  });

  describe("list", () => {
    it("is empty for a location without operators and lists only that location's active ones", async () => {
      expect(await operators()).toEqual([]);
      await invite("a@clinic.example");
      await invite("b@clinic.example", { locationId: "loc_2" });
      expect((await operators()).map((o) => o.email)).toEqual(["a@clinic.example"]);
      expect((await operators("loc_2")).map((o) => o.email)).toEqual(["b@clinic.example"]);
    });

    it("leaves out a stray assignment of another provider's operator", async () => {
      const theirs = state.addUser("desk@other.example", "OPERATOR", "org_2");
      state.addLink("loc_1", theirs.id);
      expect(await operators()).toEqual([]);
      expect(JSON.stringify(await operators())).not.toMatch(/passwordHash|tokenHash/);
    });
  });

  describe("remove", () => {
    async function activeOperator() {
      await invite("desk@clinic.example");
      await setPassword(emailedToken());
      const user = state.users[0]!;
      return { user, headers: await bearer(user.id, "OPERATOR") };
    }

    const reopen = (headers: Record<string, string>) =>
      reopenPost(
        new Request("http://localhost/api/v1/queue/reopen", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({ locationId: "loc_1" }),
        }),
      );
    const myLocations = async (headers: Record<string, string>) =>
      ((await (await staffLocationsGet(new Request("http://localhost/api/v1/queue/locations", { headers }))).json()) as {
        locations: Array<{ id: string }>;
      }).locations.map((l) => l.id);

    it("deactivates the assignment, revokes every session and writes an audit row", async () => {
      const { user } = await activeOperator();
      state.addSession(user.id);
      state.addSession(user.id);
      const bystander = state.addSession("someone_else");

      const res = await remove(user.id);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ removed: true });
      expect(state.links[0]!.isActive).toBe(false);
      expect(state.sessions.filter((s) => s.userId === user.id).every((s) => s.revokedAt !== null)).toBe(true);
      expect(bystander.revokedAt).toBeNull();
      expect(state.audit.at(-1)).toEqual(
        expect.objectContaining({ actorId: "sp_1", action: "OPERATOR_REMOVED", entityType: "LocationOperator", entityId: `loc_1:${user.id}` }),
      );
      expect(await operators()).toEqual([]);

      const again = await remove(user.id);
      expect(again.status).toBe(404);
      expect(await errorCode(again)).toBe("OPERATOR_NOT_FOUND");
    });

    it("takes away the operator's access at once, even with an access token that is still valid", async () => {
      const { user, headers } = await activeOperator();
      expect(await myLocations(headers)).toEqual(["loc_1"]);
      expect((await reopen(headers)).status).toBe(200);

      await remove(user.id);

      expect(await myLocations(headers)).toEqual([]);
      // QM-130: answered like a location that doesn't exist.
      expect(await errorCode(await reopen(headers))).toBe("LOCATION_NOT_FOUND");
      const stream = await streamGet(
        new Request("http://localhost/api/v1/queue/stream?locationId=loc_1", { headers }),
      );
      expect(stream.status).toBe(404);
    });

    it("only removes them from that location", async () => {
      const { user, headers } = await activeOperator();
      await invite(user.email, { locationId: "loc_2" });
      await remove(user.id);
      expect(await myLocations(headers)).toEqual(["loc_2"]);
    });

    it("deletes an account that never set a password: its link is dead and the address is free again", async () => {
      await invite("typo@clinic.example");
      const token = emailedToken();
      await remove(state.users[0]!.id);

      expect((await setPassword(token)).status).toBe(400);
      expect(state.users).toHaveLength(0);
      expect(state.tokens).toHaveLength(0);
      expect(state.audit.map((row) => row.action)).toEqual(["OPERATOR_INVITED", "OPERATOR_REMOVED", "ACCOUNT_DELETED"]);
    });

    it("keeps a pending operator's account and link while another location still has them", async () => {
      await invite("desk@clinic.example");
      await invite("desk@clinic.example", { locationId: "loc_2" });
      const token = emailedToken(1);
      await remove(state.users[0]!.id);

      expect(state.users).toHaveLength(1);
      expect((await operators("loc_2")).map((o) => o.status)).toEqual(["INVITE_PENDING"]);
      expect((await setPassword(token)).status).toBe(200);
    });

    it("deletes a never-activated account whose only other assignment is at a deleted location", async () => {
      await invite("typo@clinic.example");
      await invite("typo@clinic.example", { locationId: "loc_2" });
      const token = emailedToken(1);
      state.locations.find((l) => l.id === "loc_2")!.deletedAt = new Date();

      await remove(state.users[0]!.id);

      expect(state.users).toHaveLength(0);
      expect((await setPassword(token)).status).toBe(400);
    });

    it("deletes it the way an account deletion does: the invite's email is scrubbed and the deletion is audited", async () => {
      await invite("typo@clinic.example");
      const userId = state.users[0]!.id;
      await remove(userId);

      const invited = state.audit.find((a) => a.action === "OPERATOR_INVITED")!;
      expect(JSON.stringify(invited.metadata ?? null)).not.toContain("typo@clinic.example");
      expect(state.audit).toContainEqual(
        expect.objectContaining({ actorId: null, action: "ACCOUNT_DELETED", entityType: "User", entityId: userId }),
      );
      expect(state.audit).toContainEqual(expect.objectContaining({ actorId: "sp_1", action: "OPERATOR_REMOVED" }));
    });

    it("takes no lock on an account that is not an operator at the caller's location", async () => {
      const stranger = state.addUser("visitor@example.com", "USER");
      const lock = vi.spyOn(state.db, "$queryRaw");
      const res = await remove(stranger.id);
      expect(res.status).toBe(404);
      expect(lock).not.toHaveBeenCalled();
    });

    it("never deletes an account that has a password", async () => {
      const { user } = await activeOperator();
      await remove(user.id);
      expect(state.users).toEqual([expect.objectContaining({ id: user.id })]);
      expect(state.links).toEqual([expect.objectContaining({ userId: user.id, isActive: false })]);
    });

    it("reactivates a removed operator on re-invite, keeping their password", async () => {
      const { user, headers } = await activeOperator();
      const hashBefore = user.passwordHash;
      await remove(user.id);

      const res = await invite(user.email);
      expect(res.status).toBe(201);
      expect(((await res.json()) as InviteOperatorResponse).outcome).toBe("ASSIGNED");
      expect(state.links).toEqual([expect.objectContaining({ userId: user.id, isActive: true })]);
      expect(user.passwordHash).toBe(hashBefore);
      expect(await myLocations(headers)).toEqual(["loc_1"]);
      expect((await operators())[0]!.status).toBe("ACTIVE");
    });

    it("ends the removed operator's open queue stream, and nobody else's", async () => {
      const { user, headers } = await activeOperator();
      const open = async (h: Record<string, string>) => {
        const res = await streamGet(new Request("http://localhost/api/v1/queue/stream?locationId=loc_1", { headers: h }));
        expect(res.status).toBe(200);
        const reader = res.body!.getReader();
        expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: connected");
        return reader;
      };
      const operatorStream = await open(headers);
      const ownerStream = await open(await owner());

      await remove(user.id);

      const last = await operatorStream.read();
      expect(new TextDecoder().decode(last.value)).toContain("event: access.revoked");
      expect((await operatorStream.read()).done).toBe(true);

      // The owner's stream is still open: its next frame is a queue update, not an end.
      const { publishQueueUpdate } = await import("@/lib/queue/events");
      publishQueueUpdate("loc_1", "status");
      const next = await ownerStream.read();
      expect(next.done).toBe(false);
      expect(new TextDecoder().decode(next.value)).toContain("event: queue.updated");
      await ownerStream.cancel();
    });
  });

  // QM-195: vitest doesn't stop a test that times out. Its remaining requests ran on into the next
  // tests' fresh database, email spy and rate limits, so one timeout failed eight later tests.
  // The two tests run together and in this order: the second releases what the first left behind.
  describe("a test that runs on past its end", () => {
    let releaseLeftover!: () => void;
    let leftover: Promise<Response>;

    it("leaves an invite behind", () => {
      const nextTestStarted = new Promise<void>((resolve) => (releaseLeftover = resolve));
      leftover = nextTestStarted.then(() => invite("late@clinic.example"));
      leftover.catch(() => undefined);
    });

    it("can't reach the next test's database or email", async () => {
      expect(leftover).toBeDefined();
      releaseLeftover();
      await expect(leftover).rejects.toThrow(/ended/);
      expect(state.users).toHaveLength(0);
      expect(state.audit).toHaveLength(0);
      expect(send).not.toHaveBeenCalled();
    });
  });
});
