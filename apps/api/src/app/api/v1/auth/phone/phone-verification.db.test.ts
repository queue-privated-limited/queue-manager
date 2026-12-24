import { PrismaPg } from "@prisma/adapter-pg";
import * as Sentry from "@sentry/nextjs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { PrismaClient } from "../../../../../../generated/prisma/client";
import { deleteAccountData } from "@/lib/account/deleteAccount";
import { signAccessToken } from "@/lib/auth/jwt";
import { PHONE_CHECK_MIN_RESPONSE_MS, sweepPhoneVerifications } from "@/lib/notifications/phoneVerifyCaps";
import { recipientHash, resetSendCapStateForTests } from "@/lib/notifications/sendCaps";
import { resetVerifyProviderStateForTests } from "@/lib/notifications/verifyProvider";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { holdResponseUntil } from "@/lib/responseFloor";
import { dropAfterTasks, runAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { GET as meGet, PATCH as mePatch } from "../me/route";
import { POST as checkPost } from "./verify/check/route";
import { POST as startPost } from "./verify/start/route";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
// The check's 1.5 s floor (ADR-008) is tested on its own below; elsewhere it would add 1.5 s per check.
vi.mock("@/lib/responseFloor", () => ({ holdResponseUntil: vi.fn(async () => undefined) }));

/**
 * QM-214 against a real Postgres, as ADR-008 specifies: start and check bound to the account's
 * newest pending row, the always-202 start, the durable caps counted from committed rows (so they
 * survive a restart), the same answers whatever the row's send status, PATCH and account deletion
 * racing the after-response send, and the triggers that keep `phoneVerifiedAt` honest.
 * Runs only when TEST_DATABASE_URL names a database prepared by `prisma migrate deploy`; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm214${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
// Phones unique to this run, so rows another run left behind can't count against these.
const stem = `+916${String(Date.now() % 1e7).padStart(7, "0")}`;
let phoneSeq = 10;
const newPhone = () => {
  if (phoneSeq > 99) throw new Error("this run used up its test phones");
  return `${stem}${phoneSeq++}`;
};

const TWILIO = {
  TWILIO_ACCOUNT_SID: "AC214",
  TWILIO_API_KEY_SID: "SK214",
  TWILIO_API_KEY_SECRET: "key-secret",
  TWILIO_VERIFY_SERVICE_SID: "VA214",
};
const ACCEPTED = { status: "CODE_SENT_IF_ALLOWED" };
const INCORRECT = { status: 400, code: "PHONE_CODE_INCORRECT" };
const EXPIRED = { status: 400, code: "PHONE_CODE_EXPIRED" };

describe.skipIf(!url)("phone verification (QM-214, ADR-008)", { timeout: 60_000 }, () => {
  let db: PrismaClient;
  const extraClients: PrismaClient[] = [];
  const phonesUsed: string[] = [];
  let fetchMock: MockInstance<typeof fetch>;
  /** What Verify's VerificationCheck answers next; a function runs first (to race it). */
  let checkAnswer: () => Promise<Response>;
  /** What Verify's Verifications (start) answers next. */
  let startAnswer: () => Promise<Response>;
  let verifySeq = 0;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });

  afterAll(async () => {
    if (!db) return;
    const hashes = phonesUsed.map(recipientHash);
    await db.phoneVerification.deleteMany({ where: { OR: [{ userId: { startsWith: run } }, { phoneHash: { in: hashes } }] } });
    await db.auditLog.deleteMany({ where: { OR: [{ entityId: { startsWith: run } }, { actorId: { startsWith: run } }] } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
    await Promise.all(extraClients.map((c) => c.$disconnect()));
  });

  beforeEach(() => {
    dropAfterTasks();
    resetRateLimiterForTests();
    resetSendCapStateForTests();
    resetVerifyProviderStateForTests();
    vi.mocked(Sentry.captureMessage).mockClear();
    vi.mocked(holdResponseUntil).mockClear();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
    for (const [name, value] of Object.entries(TWILIO)) vi.stubEnv(name, value);
    startAnswer = async () => new Response(JSON.stringify({ sid: `VE${run}${verifySeq++}`, status: "pending" }), { status: 201 });
    checkAnswer = async () => new Response(JSON.stringify({ status: "approved" }), { status: 200 });
    fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const target = String(input);
      if (target.endsWith("/Verifications")) return startAnswer();
      if (target.endsWith("/VerificationCheck")) return checkAnswer();
      throw new Error(`unexpected fetch ${target}`);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /**
   * Freezes the clock at the real time; `later` moves it on. Never a fixed date: other suites share
   * this database and sweep the whole table on the real clock, which clears a row's phone once it
   * expires (10 minutes after it is made) and deletes it after 48 hours (QM-225).
   */
  const freezeClock = () => vi.useFakeTimers({ toFake: ["Date"], now: vi.getRealSystemTime() });
  const later = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));
  const verifyStarts = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/Verifications")).length;
  const verifyChecks = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/VerificationCheck")).length;

  const account = async (name: string, phone: string | null = null) => {
    await db.user.create({
      data: { id: id(name), name, email: `${id(name)}@qm214.example`, passwordHash: "x", role: "USER", phone },
    });
    return id(name);
  };

  const call = async (handler: (r: Request) => Promise<Response>, userId: string, method: string, body?: unknown) => {
    const { token } = await signAccessToken({ sub: userId, email: `${userId}@qm214.example`, role: "USER" });
    return handler(
      new Request("http://localhost/api/v1/auth/x", {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "cf-connecting-ip": `198.51.100.${phoneSeq % 250}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  };
  const start = (userId: string, phone: string) => {
    phonesUsed.push(phone);
    return call(startPost, userId, "POST", { phone });
  };
  const check = (userId: string, code = "123456") => call(checkPost, userId, "POST", { code });
  const patch = (userId: string, phone: string) => {
    phonesUsed.push(phone);
    return call(mePatch, userId, "PATCH", { phone });
  };
  const answer = async (res: Response) => ({ status: res.status, code: ((await res.json()) as { error?: { code?: string } }).error?.code });
  /** Stands for a suite running beside this one: a code it has just sent, which it deletes when it is done (QM-230). */
  const besideRow = () => {
    const phone = newPhone();
    phonesUsed.push(phone);
    const now = vi.getRealSystemTime();
    return db.phoneVerification.create({
      data: { purpose: "ACCOUNT", phoneHash: recipientHash(phone), sendStatus: "SENT", createdAt: new Date(now), expiresAt: new Date(now + 10 * 60_000) },
    });
  };
  const rows = (userId: string) =>
    db.phoneVerification.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const userRow = (userId: string) => db.user.findUniqueOrThrow({ where: { id: userId }, select: { phone: true, phoneVerifiedAt: true } });

  describe("start and check", () => {
    it("sends the code after the response, then verifies the account's phone from its pending row", async () => {
      const userId = await account("happy", "+919000000001");
      const phone = newPhone();

      const started = await start(userId, phone);
      expect(started.status).toBe(202);
      expect(await started.json()).toEqual(ACCEPTED);
      // Committed before Verify is called: RESERVED, with the phone, and no call made yet.
      expect(verifyStarts()).toBe(0);
      const [reserved] = await rows(userId);
      expect(reserved).toMatchObject({ purpose: "ACCOUNT", sendStatus: "RESERVED", phone, phoneHash: recipientHash(phone), checkCount: 0 });
      expect(reserved!.expiresAt.getTime() - reserved!.createdAt.getTime()).toBe(10 * 60_000);

      await runAfterTasks();
      expect(verifyStarts()).toBe(1);
      const [sent] = await rows(userId);
      expect(sent).toMatchObject({ sendStatus: "SENT", phone });
      expect(sent!.verificationSid).toMatch(/^VE/);

      const checked = await check(userId);
      expect(checked.status).toBe(200);
      const body = (await checked.json()) as { user: { phone: string; phoneVerified: boolean } };
      expect(body.user).toMatchObject({ phone, phoneVerified: true });
      const [checkInit] = fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/VerificationCheck")).map(([, init]) => init);
      expect(new URLSearchParams(String(checkInit?.body)).get("VerificationSid")).toBe(sent!.verificationSid);

      const user = await userRow(userId);
      expect(user.phone).toBe(phone);
      expect(user.phoneVerifiedAt).toBeInstanceOf(Date);
      // Closed: consumed, its phone and Verify id gone.
      const [consumed] = await rows(userId);
      expect(consumed).toMatchObject({ phone: null, verificationSid: null, checkCount: 1 });
      expect(consumed!.consumedAt).toBeInstanceOf(Date);
      const audit = await db.auditLog.findMany({ where: { actorId: userId, action: "PHONE_VERIFIED" } });
      expect(audit).toHaveLength(1);
      expect(JSON.stringify(audit)).not.toContain(phone.slice(3));
    });

    it("start for A, PATCH to B, check A's code: B is not verified and A is not written", async () => {
      const userId = await account("abpatch", "+919000000002");
      const a = newPhone();
      const b = newPhone();
      expect((await start(userId, a)).status).toBe(202);
      await runAfterTasks();

      expect((await patch(userId, b)).status).toBe(200);
      expect(await answer(await check(userId))).toEqual(EXPIRED);
      // Closed by the PATCH before Verify was asked.
      expect(verifyChecks()).toBe(0);
      expect(await userRow(userId)).toEqual({ phone: b, phoneVerifiedAt: null });
    });

    it("a PATCH landing while Verify answers the check leaves the new phone unverified", async () => {
      const userId = await account("abrace", "+919000000003");
      const a = newPhone();
      const b = newPhone();
      expect((await start(userId, a)).status).toBe(202);
      await runAfterTasks();

      checkAnswer = async () => {
        expect((await patch(userId, b)).status).toBe(200);
        return new Response(JSON.stringify({ status: "approved" }), { status: 200 });
      };
      expect(await answer(await check(userId))).toEqual(EXPIRED);
      expect(await userRow(userId)).toEqual({ phone: b, phoneVerifiedAt: null });
    });

    it("a newer start closes the older row: its code no longer verifies", async () => {
      freezeClock();
      const userId = await account("newer");
      const first = newPhone();
      expect((await start(userId, first)).status).toBe(202);
      await runAfterTasks();
      later(61_000);
      expect((await start(userId, newPhone())).status).toBe(202);
      const [older, newer] = await rows(userId);
      expect(older).toMatchObject({ phone: null, verificationSid: null });
      expect(older!.supersededAt).toBeInstanceOf(Date);
      expect(newer!.supersededAt).toBeNull();
      // The newest row is still RESERVED: the check answers like a wrong code, without Verify.
      expect(await answer(await check(userId))).toEqual(INCORRECT);
      expect(verifyChecks()).toBe(0);
      expect((await userRow(userId)).phoneVerifiedAt).toBeNull();
    });

    it("answers PHONE_CODE_EXPIRED with no row, and after the row's 10 minutes", async () => {
      freezeClock();
      const userId = await account("expired");
      expect(await answer(await check(userId))).toEqual(EXPIRED);
      expect((await start(userId, newPhone())).status).toBe(202);
      await runAfterTasks();
      later(10 * 60_000 + 1);
      expect(await answer(await check(userId))).toEqual(EXPIRED);
      expect(verifyChecks()).toBe(0);
    });

    it("answers a row older than the check window EXPIRED without writing to it", async () => {
      freezeClock();
      const userId = await account("stale");
      expect((await start(userId, newPhone())).status).toBe(202);
      later(71 * 60_000);
      for (let i = 0; i < 3; i++) expect(await answer(await check(userId))).toEqual(EXPIRED);
      expect((await rows(userId))[0]!.checkCount).toBe(0);
    });

    it("maps Verify's not found to PHONE_CODE_INCORRECT, and 5xx to 503, which still counts", async () => {
      const userId = await account("mapping");
      expect((await start(userId, newPhone())).status).toBe(202);
      await runAfterTasks();

      checkAnswer = async () => new Response(JSON.stringify({ code: 20404 }), { status: 404 });
      expect(await answer(await check(userId))).toEqual(INCORRECT);
      checkAnswer = async () => new Response("{}", { status: 503 });
      expect(await answer(await check(userId))).toEqual({ status: 503, code: "PHONE_VERIFICATION_UNAVAILABLE" });
      expect((await rows(userId))[0]!.checkCount).toBe(2);
    });

    it("answers 503 while Verify isn't configured, and saying nothing about the phone", async () => {
      vi.unstubAllEnvs();
      const userId = await account("unconfigured");
      const res = await start(userId, newPhone());
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body).toMatchObject({ error: { code: "PHONE_VERIFICATION_UNAVAILABLE" } });
      expect(JSON.stringify(body)).not.toContain(stem.slice(3));
      expect(await answer(await check(userId))).toEqual({ status: 503, code: "PHONE_VERIFICATION_UNAVAILABLE" });
      expect(await rows(userId)).toEqual([]);
    });

    it("refuses a number that isn't an Indian mobile with the usual validation error", async () => {
      const userId = await account("foreign");
      const res = await call(startPost, userId, "POST", { phone: "+14155551234" });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    });

    it("is for visitors only", async () => {
      const { token } = await signAccessToken({ sub: id("staff"), email: "staff@qm214.example", role: "OPERATOR" });
      for (const handler of [startPost, checkPost]) {
        const res = await handler(
          new Request("http://localhost/api/v1/auth/x", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({ phone: "+919876543210", code: "123456" }),
          }),
        );
        expect(res.status).toBe(403);
      }
    });
  });

  describe("enumeration-neutral answers", () => {
    it("answers start the same, and calls nobody, once another account spent the phone's daily budget", async () => {
      const shared = newPhone();
      for (let i = 0; i < 5; i++) {
        const other = await account(`spender${i}`);
        const res = await start(other, shared);
        expect(res.status).toBe(202);
      }
      await runAfterTasks();
      const callsBefore = verifyStarts();

      const userId = await account("blocked");
      const blocked = await start(userId, shared);
      const fresh = await start(await account("fresh"), newPhone());
      expect(blocked.status).toBe(fresh.status);
      expect(await blocked.json()).toEqual(await fresh.json());

      const [row] = await rows(userId);
      // Counted by hash only: a suppressed row never holds the phone.
      expect(row).toMatchObject({ sendStatus: "SUPPRESSED", errorCode: "PHONE_CAP", phone: null, phoneHash: recipientHash(shared) });
      await runAfterTasks();
      // Only the fresh phone's code went out.
      expect(verifyStarts()).toBe(callsBefore + 1);
    });

    it("answers a 429 the same for every phone, from the account's own rows", async () => {
      freezeClock();
      const cappedPhone = newPhone();
      for (let i = 0; i < 5; i++) expect((await start(await account(`cap${i}`), cappedPhone)).status).toBe(202);

      const one = await account("cooldown1");
      const two = await account("cooldown2");
      expect((await start(one, newPhone())).status).toBe(202);
      expect((await start(two, newPhone())).status).toBe(202);
      later(20_000);
      const free = await start(one, newPhone());
      const capped = await start(two, cappedPhone);
      expect(free.status).toBe(429);
      expect(capped.status).toBe(429);
      const freeBody = await free.json();
      expect(freeBody).toEqual(await capped.json());
      expect(freeBody).toMatchObject({ error: { code: "RATE_LIMITED", details: { retryAfterSeconds: 40 } } });
    });

    it("gives the same answers to a run of checks whether the row is RESERVED then SENT, SUPPRESSED or FAILED", async () => {
      const sequences: Record<string, Array<{ status: number; code?: string }>> = {};
      const sixChecks = async (userId: string, between?: () => Promise<void>) => {
        const out = [];
        for (let i = 0; i < 6; i++) {
          if (i === 2 && between) await between();
          out.push(await answer(await check(userId)));
        }
        return out;
      };
      // Verify says "pending": a wrong code.
      checkAnswer = async () => new Response(JSON.stringify({ status: "pending" }), { status: 200 });

      // RESERVED for two checks (the code still on its way), then SENT.
      const reserved = await account("seqreserved");
      expect((await start(reserved, newPhone())).status).toBe(202);
      sequences.reservedThenSent = await sixChecks(reserved, () => runAfterTasks());
      expect((await rows(reserved))[0]!.sendStatus).toBe("SENT");
      // Checks 3 to 5 reached Verify; the 6th never did.
      expect(verifyChecks()).toBe(3);

      // SUPPRESSED by the per-phone cap.
      const shared = newPhone();
      for (let i = 0; i < 5; i++) expect((await start(await account(`seqspend${i}`), shared)).status).toBe(202);
      dropAfterTasks();
      const suppressed = await account("seqsuppressed");
      expect((await start(suppressed, shared)).status).toBe(202);
      expect((await rows(suppressed))[0]!.sendStatus).toBe("SUPPRESSED");
      sequences.suppressed = await sixChecks(suppressed);

      // FAILED: Verify refused the start after the response.
      startAnswer = async () => new Response(JSON.stringify({ code: 60200 }), { status: 400 });
      const failed = await account("seqfailed");
      const failedPhone = newPhone();
      expect((await start(failed, failedPhone)).status).toBe(202);
      await runAfterTasks();
      const [failedRow] = await rows(failed);
      expect(failedRow).toMatchObject({ sendStatus: "FAILED", errorCode: "PROVIDER_REJECTED", phone: null, verificationSid: null });
      // Reported, with the row's id and our code only.
      expect(Sentry.captureMessage).toHaveBeenCalledWith(
        "Phone verification send failed",
        expect.objectContaining({ tags: { phone_verification_id: failedRow!.id, code: "PROVIDER_REJECTED" } }),
      );
      sequences.failed = await sixChecks(failed);

      const expected = [INCORRECT, INCORRECT, INCORRECT, INCORRECT, INCORRECT, EXPIRED];
      expect(sequences).toEqual({ reservedThenSent: expected, suppressed: expected, failed: expected });
      // Every check counted on the row, whatever its status.
      expect((await rows(suppressed))[0]!.checkCount).toBe(6);
    });

    it("fails the 6th check even with the right code", async () => {
      const userId = await account("sixth");
      expect((await start(userId, newPhone())).status).toBe(202);
      await runAfterTasks();
      checkAnswer = async () => new Response(JSON.stringify({ status: "pending" }), { status: 200 });
      for (let i = 0; i < 5; i++) expect(await answer(await check(userId))).toEqual(INCORRECT);
      checkAnswer = async () => new Response(JSON.stringify({ status: "approved" }), { status: 200 });
      expect(await answer(await check(userId))).toEqual(EXPIRED);
      expect(verifyChecks()).toBe(5);
      expect((await userRow(userId)).phoneVerifiedAt).toBeNull();
    });
  });

  describe("durable caps", () => {
    it("refuses the 11th check in the hour with 429, also against rows left RESERVED", async () => {
      freezeClock();
      const userId = await account("checks");
      expect((await start(userId, newPhone())).status).toBe(202);
      for (let i = 0; i < 5; i++) expect((await check(userId)).status).toBe(400);
      later(61_000);
      expect((await start(userId, newPhone())).status).toBe(202);
      for (let i = 0; i < 5; i++) expect((await check(userId)).status).toBe(400);
      const refused = await check(userId);
      expect(refused.status).toBe(429);
      expect(await refused.json()).toMatchObject({ error: { code: "RATE_LIMITED", details: { retryAfterSeconds: expect.any(Number) } } });
      expect(verifyChecks()).toBe(0);
    });

    it("keeps the account and phone caps across a restart: they are counted from committed rows", async () => {
      freezeClock();
      const userId = await account("restart");
      for (let i = 0; i < 3; i++) {
        expect((await start(userId, newPhone())).status).toBe(202);
        later(61_000);
      }
      const shared = newPhone();
      for (let i = 0; i < 5; i++) expect((await start(await account(`restartspend${i}`), shared)).status).toBe(202);

      // A restart: a new client, a new rate limiter, no process state.
      const fresh = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
      extraClients.push(fresh);
      vi.mocked(prismaModule.getPrisma).mockReturnValue(fresh);
      resetRateLimiterForTests();
      resetSendCapStateForTests();
      dropAfterTasks();

      expect(await answer(await start(userId, newPhone()))).toEqual({ status: 429, code: "RATE_LIMITED" });
      const other = await account("restartother");
      expect((await start(other, shared)).status).toBe(202);
      expect((await rows(other))[0]).toMatchObject({ sendStatus: "SUPPRESSED", errorCode: "PHONE_CAP" });
    });

    it("allows 5 a day per account, then 429 until the oldest is 24 hours old", async () => {
      freezeClock();
      const userId = await account("daily");
      for (let i = 0; i < 5; i++) {
        expect((await start(userId, newPhone())).status).toBe(202);
        // Three an hour: spread them out.
        later(i === 2 ? 61 * 60_000 : 61_000);
      }
      const refused = await start(userId, newPhone());
      expect(refused.status).toBe(429);
      const { error } = (await refused.json()) as { error: { details: { retryAfterSeconds: number } } };
      const [oldest] = await rows(userId);
      expect(error.details.retryAfterSeconds).toBe(Math.ceil((oldest!.createdAt.getTime() + 24 * 3_600_000 - Date.now()) / 1000));
    });

    it("suppresses past the global budget, answers 202 and reports it once", async () => {
      // The budget counts the whole table from 24 hours ago on, so on the real clock rows other suites
      // add or delete would move the count (QM-230). Ten years ahead it holds only this test's rows.
      // Nothing after the response runs here: a sweep on this clock would clear every suite's rows.
      vi.useFakeTimers({ toFake: ["Date"], now: vi.getRealSystemTime() + 10 * 365 * 24 * 3_600_000 });
      // Left by a run stopped before its cleanup; no other suite writes rows a year or more ahead.
      const yearAhead = new Date(vi.getRealSystemTime() + 365 * 24 * 3_600_000);
      await db.phoneVerification.deleteMany({ where: { createdAt: { gte: yearAhead } } });
      vi.stubEnv("OTP_CAP_GLOBAL_DAY", "2");
      const startAs = async (name: string) => {
        const userId = await account(name);
        const res = await start(userId, newPhone());
        expect(res.status).toBe(202);
        expect(await res.json()).toEqual(ACCEPTED);
        return (await rows(userId))[0];
      };

      // Another suite's rows come and go: they neither use the budget up nor free it.
      const beside = await besideRow();
      expect(await startAs("global1")).toMatchObject({ sendStatus: "RESERVED" });
      expect(await startAs("global2")).toMatchObject({ sendStatus: "RESERVED" });
      expect(Sentry.captureMessage).not.toHaveBeenCalled();
      await db.phoneVerification.delete({ where: { id: beside.id } });

      for (const name of ["global3", "global4"]) {
        expect(await startAs(name)).toMatchObject({ sendStatus: "SUPPRESSED", errorCode: "GLOBAL_CAP", phone: null });
      }
      expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
      expect(Sentry.captureMessage).toHaveBeenCalledWith("Global send budget reached", expect.objectContaining({ tags: expect.objectContaining({ budget: "otp" }) }));
    });
  });

  describe("the after-response send is conditional", () => {
    it("a PATCH between the start's commit and the Verify call: no call, no id stored", async () => {
      const userId = await account("patchbefore", "+919000000004");
      expect((await start(userId, newPhone())).status).toBe(202);
      expect((await patch(userId, newPhone())).status).toBe(200);
      await runAfterTasks();
      expect(verifyStarts()).toBe(0);
      expect((await rows(userId))[0]).toMatchObject({ verificationSid: null, phone: null });
    });

    it("an account deletion between the start's commit and the Verify call: no call, no id stored", async () => {
      const userId = await account("deletebefore");
      expect((await start(userId, newPhone())).status).toBe(202);
      const [row] = await rows(userId);
      await db.$transaction((tx) => deleteAccountData(tx, userId));
      await runAfterTasks();
      expect(verifyStarts()).toBe(0);
      const after = await db.phoneVerification.findUniqueOrThrow({ where: { id: row!.id } });
      expect(after).toMatchObject({ userId: null, phone: null, verificationSid: null, phoneHash: row!.phoneHash });
    });

    it("a PATCH while Verify answers the start: the id isn't stored", async () => {
      const userId = await account("patchduring", "+919000000005");
      expect((await start(userId, newPhone())).status).toBe(202);
      startAnswer = async () => {
        expect((await patch(userId, newPhone())).status).toBe(200);
        return new Response(JSON.stringify({ sid: "VElate", status: "pending" }), { status: 201 });
      };
      await runAfterTasks();
      expect(verifyStarts()).toBe(1);
      expect((await rows(userId))[0]).toMatchObject({ verificationSid: null, phone: null });
      expect((await rows(userId))[0]!.supersededAt).toBeInstanceOf(Date);
    });

    it("an account deletion while Verify answers the start: the id isn't stored", async () => {
      const userId = await account("deleteduring");
      expect((await start(userId, newPhone())).status).toBe(202);
      const [row] = await rows(userId);
      startAnswer = async () => {
        await db.$transaction((tx) => deleteAccountData(tx, userId));
        return new Response(JSON.stringify({ sid: "VElate", status: "pending" }), { status: 201 });
      };
      await runAfterTasks();
      expect(await db.phoneVerification.findUniqueOrThrow({ where: { id: row!.id } })).toMatchObject({
        userId: null,
        verificationSid: null,
        phone: null,
      });
    });
  });

  describe("PATCH /auth/me and GET /auth/me", () => {
    const verify = async (userId: string, phone: string) => {
      expect((await start(userId, phone)).status).toBe(202);
      await runAfterTasks();
      expect((await check(userId)).status).toBe(200);
    };

    it("clears verification and closes open rows when the phone changes, and audits it without the phone", async () => {
      freezeClock();
      const userId = await account("patchclear");
      const phone = newPhone();
      await verify(userId, phone);
      later(61_000);
      expect((await start(userId, newPhone())).status).toBe(202);

      const next = newPhone();
      const res = await patch(userId, next);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { user: { phoneVerified: boolean } }).user.phoneVerified).toBe(false);
      expect(await userRow(userId)).toEqual({ phone: next, phoneVerifiedAt: null });
      const open = (await rows(userId)).filter((r) => !r.consumedAt && !r.supersededAt);
      expect(open).toEqual([]);
      const audit = await db.auditLog.findFirstOrThrow({ where: { actorId: userId, action: "PROFILE_PHONE_UPDATED" } });
      expect(audit.metadata).toEqual({ verificationCleared: true });
    });

    it("keeps verification when the same phone is saved again", async () => {
      const userId = await account("patchsame");
      const phone = newPhone();
      await verify(userId, phone);
      expect((await patch(userId, phone)).status).toBe(200);
      expect((await userRow(userId)).phoneVerifiedAt).toBeInstanceOf(Date);
    });

    it("says on GET whether the phone is verified and whether verification is available", async () => {
      const userId = await account("meget");
      const before = (await (await call(meGet, userId, "GET")).json()) as { user: { phoneVerified: boolean }; alerts: { phoneVerification: boolean } };
      expect(before.user.phoneVerified).toBe(false);
      expect(before.alerts.phoneVerification).toBe(true);
      await verify(userId, newPhone());
      const after = (await (await call(meGet, userId, "GET")).json()) as { user: { phoneVerified: boolean } };
      expect(after.user.phoneVerified).toBe(true);
      vi.unstubAllEnvs();
      const off = (await (await call(meGet, userId, "GET")).json()) as { alerts: { phoneVerification: boolean } };
      expect(off.alerts.phoneVerification).toBe(false);
    });
  });

  describe("the database keeps phoneVerifiedAt honest (triggers)", () => {
    it("clears it on any change to the phone, whichever code writes it", async () => {
      const userId = await account("trigger", "+919000000006");
      await db.user.update({ where: { id: userId }, data: { phoneVerifiedAt: new Date() } });
      await db.user.update({ where: { id: userId }, data: { phone: "+919000000006" } });
      expect((await userRow(userId)).phoneVerifiedAt).toBeInstanceOf(Date);
      await db.user.update({ where: { id: userId }, data: { phone: "+919000000007" } });
      expect((await userRow(userId)).phoneVerifiedAt).toBeNull();
      await db.$executeRaw`UPDATE "User" SET "phoneVerifiedAt" = now() WHERE id = ${userId}`;
      await db.$executeRaw`UPDATE "User" SET phone = NULL WHERE id = ${userId}`;
      expect((await userRow(userId)).phoneVerifiedAt).toBeNull();
    });

    it("keeps the time a write sets together with the phone (a successful check)", async () => {
      const userId = await account("triggerboth", "+919000000008");
      const when = new Date("2026-12-19T07:00:00.000Z");
      await db.user.update({ where: { id: userId }, data: { phone: "+919000000009", phoneVerifiedAt: when } });
      expect(await userRow(userId)).toEqual({ phone: "+919000000009", phoneVerifiedAt: when });
    });

    it("refuses an insert that starts verified: it stores null", async () => {
      await db.user.create({
        data: {
          id: id("insert"),
          name: "Insert",
          email: `${id("insert")}@qm214.example`,
          passwordHash: "x",
          phone: "+919000000010",
          phoneVerifiedAt: new Date(),
        },
      });
      expect((await userRow(id("insert"))).phoneVerifiedAt).toBeNull();
      await db.$executeRaw`INSERT INTO "User" (id, name, email, "passwordHash", "updatedAt", "phoneVerifiedAt") VALUES (${id("rawinsert")}, 'Raw', ${`${id("rawinsert")}@qm214.example`}, 'x', now(), now())`;
      expect((await userRow(id("rawinsert"))).phoneVerifiedAt).toBeNull();
    });
  });

  describe("retention", () => {
    it("the sweep nulls a closed row's phone after its 10 minutes and deletes rows after 48 hours", async () => {
      const userId = await account("sweep");
      const now = new Date();
      const phone = newPhone();
      const base = { purpose: "ACCOUNT" as const, userId, phoneHash: recipientHash(phone), sendStatus: "SENT" as const };
      const expired = await db.phoneVerification.create({
        data: { ...base, phone, verificationSid: "VEold", createdAt: new Date(now.getTime() - 11 * 60_000), expiresAt: new Date(now.getTime() - 60_000) },
      });
      const live = await db.phoneVerification.create({
        data: { ...base, phone, verificationSid: "VElive", createdAt: now, expiresAt: new Date(now.getTime() + 10 * 60_000) },
      });
      const old = await db.phoneVerification.create({
        data: { ...base, phone: null, createdAt: new Date(now.getTime() - 49 * 3_600_000), expiresAt: new Date(now.getTime() - 48 * 3_600_000) },
      });
      await sweepPhoneVerifications(db, now);
      expect(await db.phoneVerification.findUnique({ where: { id: expired.id } })).toMatchObject({ phone: null, verificationSid: null, phoneHash: base.phoneHash });
      expect(await db.phoneVerification.findUnique({ where: { id: live.id } })).toMatchObject({ phone, verificationSid: "VElive" });
      expect(await db.phoneVerification.findUnique({ where: { id: old.id } })).toBeNull();
    });

    // QM-225: other suites share this database, and their after-response sweep runs on the real clock.
    it("the suite's frozen clock keeps its rows through another suite's sweep", async () => {
      freezeClock();
      const userId = await account("othersweep");
      const phone = newPhone();
      expect((await start(userId, phone)).status).toBe(202);
      await runAfterTasks();
      await sweepPhoneVerifications(db, new Date(vi.getRealSystemTime()));
      const kept = await rows(userId);
      expect(kept).toHaveLength(1);
      expect(kept[0]).toMatchObject({ sendStatus: "SENT", phone, verificationSid: expect.stringMatching(/^VE/) });
    });
  });

  describe("the check's 1.5 s floor (ADR-008)", () => {
    it("holds a wrong-code answer and a success to the floor, after the commit: no lock is held while it waits", async () => {
      const actual = await vi.importActual<typeof import("@/lib/responseFloor")>("@/lib/responseFloor");
      const probe = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
      extraClients.push(probe);
      const lockFree: boolean[] = [];
      let probedUser = "";
      vi.mocked(holdResponseUntil).mockImplementation(async (deadline: number) => {
        // While the answer waits, another connection can take the account's row and its OTP lock.
        const rowFree = await probe
          .$transaction((tx) => tx.$queryRaw`SELECT id FROM "User" WHERE id = ${probedUser} FOR UPDATE NOWAIT`)
          .then(() => true, () => false);
        const lockKey = `otp:account:${probedUser}`;
        const [lock] = await probe.$transaction((tx) =>
          tx.$queryRaw<Array<{ got: boolean }>>`SELECT pg_try_advisory_xact_lock(213, hashtext(${lockKey})) AS got`,
        );
        lockFree.push(rowFree && Boolean(lock?.got));
        await actual.holdResponseUntil(deadline);
      });

      // A suppressed row: no Verify call, so without the floor it would answer at once.
      const shared = newPhone();
      for (let i = 0; i < 5; i++) expect((await start(await account(`floorspend${i}`), shared)).status).toBe(202);
      const suppressed = await account("floorsuppressed");
      expect((await start(suppressed, shared)).status).toBe(202);
      probedUser = suppressed;
      let began = Date.now();
      expect(await answer(await check(suppressed))).toEqual(INCORRECT);
      expect(Date.now() - began).toBeGreaterThanOrEqual(PHONE_CHECK_MIN_RESPONSE_MS);

      const verified = await account("floorverified");
      expect((await start(verified, newPhone())).status).toBe(202);
      await runAfterTasks();
      probedUser = verified;
      began = Date.now();
      expect((await check(verified)).status).toBe(200);
      expect(Date.now() - began).toBeGreaterThanOrEqual(PHONE_CHECK_MIN_RESPONSE_MS);

      expect(PHONE_CHECK_MIN_RESPONSE_MS).toBe(1500);
      expect(lockFree).toEqual([true, true]);
    });
  });
});
