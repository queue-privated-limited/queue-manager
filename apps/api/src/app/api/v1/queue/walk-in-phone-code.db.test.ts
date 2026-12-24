import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { LiveQueueResponseSchema, PhoneVerifyStartResponseSchema, WalkInPhoneCheckResponseSchema } from "@qm/shared";
import { PrismaClient } from "../../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import {
  dispatchCalledNotification,
  dispatchMissedApproachingText,
  dispatchTurnApproachingNotifications,
} from "@/lib/notifications/dispatcher";
import { PHONE_CHECK_MIN_RESPONSE_MS, PHONE_VERIFICATION_TTL_MS, sweepPhoneVerifications } from "@/lib/notifications/phoneVerifyCaps";
import type { NotificationProviders, TextAlert } from "@/lib/notifications/providers";
import { recipientHash, resetSendCapStateForTests } from "@/lib/notifications/sendCaps";
import { resetVerifyProviderStateForTests } from "@/lib/notifications/verifyProvider";
import * as prismaModule from "@/lib/prisma";
import { getLocationQueueDate } from "@/lib/queue/date";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { holdResponseUntil } from "@/lib/responseFloor";
import { dropAfterTasks, runAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { POST as accountStartPost } from "../auth/phone/verify/start/route";
import { POST as checkPost } from "./[id]/phone/verify/check/route";
import { POST as startPost } from "./[id]/phone/verify/start/route";
import { GET as liveGet } from "./live/route";
import { POST as walkInPost } from "./walk-in/route";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
// The check's 1.5 s floor is asserted by its argument; waiting it out would add 1.5 s per check.
vi.mock("@/lib/responseFloor", () => ({ holdResponseUntil: vi.fn(async () => undefined) }));

// The after-response sweep covers the whole table, and this suite moves its clock forward, so its
// sweep could clear rows of suites running beside it early. The sweep has its own test below.
vi.mock("@/lib/notifications/sendCaps", async (original) => ({
  ...(await original<typeof import("@/lib/notifications/sendCaps")>()),
  shouldSweepNow: () => false,
}));

/**
 * QM-215 against a real Postgres (ADR-008, purpose WALK_IN; QM-72's threat model, case 3): a walk-in
 * is texted only after its visitor read back a code at the desk, for that ticket only. Covers the
 * caps (3 starts per ticket, 50 a day per organization, and the shared per-phone and global ones),
 * their concurrency, and who may start and check a code.
 * Runs only when TEST_DATABASE_URL names a database prepared by `prisma migrate deploy`; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm215${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const TZ = "Asia/Kolkata";
const stem = `+917${String(Date.now() % 1e7).padStart(7, "0")}`;
let phoneSeq = 10;
const newPhone = () => {
  if (phoneSeq > 99) throw new Error("this run used up its test phones");
  return `${stem}${phoneSeq++}`;
};

const TWILIO = {
  TWILIO_ACCOUNT_SID: "AC215",
  TWILIO_API_KEY_SID: "SK215",
  TWILIO_API_KEY_SECRET: "key-secret",
  TWILIO_VERIFY_SERVICE_SID: "VA215",
};
const ACCEPTED = { status: "CODE_SENT_IF_ALLOWED" };
const INCORRECT = { status: 400, code: "PHONE_CODE_INCORRECT" };
const EXPIRED = { status: 400, code: "PHONE_CODE_EXPIRED" };
const NOT_FOUND = { status: 404, code: "ENTRY_NOT_FOUND" };

type Staff = { sub: string; role: "OPERATOR" | "SERVICE_PROVIDER" | "USER"; organizationId?: string };

describe.skipIf(!url)("walk-in desk code (QM-215, ADR-008)", { timeout: 60_000 }, () => {
  let db: PrismaClient;
  const extraClients: PrismaClient[] = [];
  const queueDate = getLocationQueueDate(TZ);
  let token = 0;
  let verifySeq = 0;
  let fetchMock: MockInstance<typeof fetch>;
  let startAnswer: () => Promise<Response>;
  let checkAnswer: () => Promise<Response>;

  const owner: Staff = { sub: id("owner"), role: "SERVICE_PROVIDER", organizationId: id("org") };
  const operator: Staff = { sub: id("operator"), role: "OPERATOR" };
  const elsewhere: Staff = { sub: id("elsewhere"), role: "OPERATOR" };
  const rival: Staff = { sub: id("rival"), role: "SERVICE_PROVIDER", organizationId: id("rivalorg") };
  const visitor: Staff = { sub: id("visitor"), role: "USER" };

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    for (const org of ["org", "rivalorg", "pendingorg"]) {
      await db.organization.create({
        data: { id: id(org), name: org, slug: id(org), reviewStatus: org === "pendingorg" ? "PENDING" : "APPROVED" },
      });
    }
    for (const [loc, org] of [["loc", "org"], ["loc2", "org"], ["rivalloc", "rivalorg"], ["pendingloc", "pendingorg"]] as const) {
      await db.serviceLocation.create({ data: { id: id(loc), organizationId: id(org), name: loc, timezone: TZ, notifyThreshold: 0 } });
    }
    for (const staff of [owner, operator, elsewhere, rival, visitor]) {
      await db.user.create({
        data: {
          id: staff.sub,
          name: staff.sub,
          email: `${staff.sub}@qm215.example`,
          passwordHash: "x",
          role: staff.role,
          operatorOrganizationId: staff.role === "OPERATOR" ? id("org") : null,
        },
      });
    }
    await db.locationOperator.create({ data: { locationId: id("loc"), userId: operator.sub } });
    await db.locationOperator.create({ data: { locationId: id("loc2"), userId: elsewhere.sub } });
  });

  afterAll(async () => {
    if (!db) return;
    const entries = await db.queueEntry.findMany({ where: { locationId: { startsWith: run } }, select: { id: true } });
    const entryIds = entries.map((e) => e.id);
    const hashes = Array.from({ length: phoneSeq }, (_, n) => recipientHash(`${stem}${String(n).padStart(2, "0")}`));
    await db.phoneVerification.deleteMany({ where: { OR: [{ phoneHash: { in: hashes } }, { userId: { startsWith: run } }] } });
    await db.auditLog.deleteMany({ where: { OR: [{ entityId: { in: entryIds } }, { entityId: { startsWith: run } }, { actorId: { startsWith: run } }] } });
    await db.notificationLog.deleteMany({ where: { queueEntryId: { in: entryIds } } });
    await db.queueEntry.deleteMany({ where: { id: { in: entryIds } } });
    await db.locationOperator.deleteMany({ where: { locationId: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
    await Promise.all(extraClients.map((c) => c.$disconnect()));
  });

  beforeEach(async () => {
    // Each test starts with the organizations' own budgets unused.
    await db.phoneVerification.deleteMany({ where: { organizationId: { startsWith: run } } });
    dropAfterTasks();
    resetRateLimiterForTests();
    resetSendCapStateForTests();
    resetVerifyProviderStateForTests();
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

  const freeze = () => vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
  const later = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));
  const verifyStarts = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/Verifications")).length;
  const verifyChecks = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/VerificationCheck")).length;

  const bearer = async (who: Staff) => {
    const { token: jwt } = await signAccessToken({ email: `${who.sub}@qm215.example`, ...who });
    return `Bearer ${jwt}`;
  };
  const post = async (
    handler: (r: Request, c: { params: Promise<Record<string, string>> }) => Promise<Response>,
    who: Staff,
    entryId: string,
    body?: unknown,
  ) =>
    handler(
      new Request("http://localhost/api/v1/queue/x", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: await bearer(who) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      { params: Promise.resolve({ id: entryId }) },
    );
  const start = (entryId: string, who: Staff = operator) => post(startPost, who, entryId);
  const check = (entryId: string, who: Staff = operator, code = "123456") => post(checkPost, who, entryId, { code });
  const answer = async (res: Response) => ({ status: res.status, code: ((await res.json()) as { error?: { code?: string } }).error?.code });

  type EntryData = Parameters<PrismaClient["queueEntry"]["create"]>[0]["data"];
  const walkIn = async (overrides: Partial<EntryData> = {}, loc = "loc") =>
    db.queueEntry.create({
      data: {
        locationId: id(loc),
        patientName: "Walk-in",
        phoneNumber: newPhone(),
        smsConsent: true,
        tokenNumber: ++token,
        queueDate,
        entryType: "WALK_IN",
        ...overrides,
      } as EntryData,
    });
  const confirmedAt = async (entryId: string) =>
    (await db.queueEntry.findUniqueOrThrow({ where: { id: entryId }, select: { phoneVerifiedAt: true } })).phoneVerifiedAt;
  const rows = (queueEntryId: string) =>
    db.phoneVerification.findMany({ where: { queueEntryId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const textProviders = () => {
    const sent = {
      sendPush: vi.fn(async () => ({ ok: true, providerMessageId: "push" })),
      sendSms: vi.fn(async (_alert: TextAlert) => ({ ok: true, providerMessageId: "SM" })),
      sendWhatsApp: vi.fn(async (_alert: TextAlert) => ({ ok: true, providerMessageId: "WA" })),
    };
    return sent as typeof sent & NotificationProviders;
  };
  const callTicket = async (entryId: string, sent: NotificationProviders) => {
    const calledAt = new Date();
    await db.queueEntry.update({ where: { id: entryId }, data: { status: "IN_PROGRESS", calledAt } });
    await dispatchCalledNotification(db, entryId, calledAt, sent);
  };

  describe("start and check", () => {
    it("texts the code to the ticket's phone after the response, and confirms that ticket only", async () => {
      const phoneNumber = newPhone();
      const entry = await walkIn({ phoneNumber });
      const sibling = await walkIn({ phoneNumber });

      const started = await start(entry.id);
      expect(started.status).toBe(202);
      const startedBody = await started.json();
      expect(startedBody).toEqual(ACCEPTED);
      expect(PhoneVerifyStartResponseSchema.safeParse(startedBody).success).toBe(true);
      expect(verifyStarts()).toBe(0);
      expect((await rows(entry.id))[0]).toMatchObject({
        purpose: "WALK_IN",
        userId: null,
        organizationId: id("org"),
        sendStatus: "RESERVED",
        phone: phoneNumber,
        phoneHash: recipientHash(phoneNumber),
      });

      await runAfterTasks();
      const [init] = fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/Verifications")).map(([, i]) => i);
      expect(new URLSearchParams(String(init?.body)).get("To")).toBe(phoneNumber);
      expect((await rows(entry.id))[0]).toMatchObject({ sendStatus: "SENT" });
      expect(await confirmedAt(entry.id)).toBeNull();

      const checked = await check(entry.id);
      expect(checked.status).toBe(200);
      const body = await checked.json();
      expect(WalkInPhoneCheckResponseSchema.parse(body)).toEqual({ entry: { id: entry.id, phoneConfirmed: true } });
      expect(JSON.stringify(body)).not.toContain(phoneNumber.slice(3));
      expect(await confirmedAt(entry.id)).toBeInstanceOf(Date);
      // That ticket only: not another ticket with the same phone, and no account.
      expect(await confirmedAt(sibling.id)).toBeNull();
      expect(await db.user.count({ where: { phone: phoneNumber } })).toBe(0);
      expect((await rows(entry.id))[0]).toMatchObject({ phone: null, verificationSid: null, checkCount: 1 });
      expect((await rows(entry.id))[0]!.consumedAt).toBeInstanceOf(Date);

      const audit = await db.auditLog.findMany({ where: { entityId: entry.id }, orderBy: { createdAt: "asc" } });
      expect(audit.map((a) => [a.action, a.actorId, a.entityType])).toEqual([
        ["WALK_IN_CODE_REQUESTED", operator.sub, "QueueEntry"],
        ["WALK_IN_PHONE_CONFIRMED", operator.sub, "QueueEntry"],
      ]);
      expect(JSON.stringify(audit)).not.toContain(phoneNumber.slice(3));
    });

    it("a code started for one ticket confirms no other ticket", async () => {
      const phoneNumber = newPhone();
      const a = await walkIn({ phoneNumber });
      const b = await walkIn({ phoneNumber });
      expect((await start(a.id)).status).toBe(202);
      await runAfterTasks();
      expect(await answer(await check(b.id))).toEqual(EXPIRED);
      expect(verifyChecks()).toBe(0);
      expect(await confirmedAt(b.id)).toBeNull();
    });

    it("answers a wrong code PHONE_CODE_INCORRECT, the 6th check EXPIRED, and confirms nothing", async () => {
      // The clock moves only when Verify answers, 400 ms a check, so the deadlines below don't depend
      // on how fast the machine is (QM-231).
      freeze();
      const entry = await walkIn();
      expect((await start(entry.id)).status).toBe(202);
      await runAfterTasks();
      checkAnswer = async () => {
        later(400);
        return new Response(JSON.stringify({ status: "pending" }), { status: 200 });
      };
      const floors: number[] = [];
      const checkFromNow = () => {
        floors.push(Date.now() + PHONE_CHECK_MIN_RESPONSE_MS);
        return check(entry.id);
      };
      for (let i = 0; i < 5; i++) expect(await answer(await checkFromNow())).toEqual(INCORRECT);
      checkAnswer = async () => new Response(JSON.stringify({ status: "approved" }), { status: 200 });
      expect(await answer(await checkFromNow())).toEqual(EXPIRED);
      expect(await confirmedAt(entry.id)).toBeNull();
      // Every 400 is held to the floor, so a suppressed code can't be told from a mistyped one. The
      // floor runs from its own request, not from Verify's answer.
      expect(vi.mocked(holdResponseUntil).mock.calls).toEqual(floors.map((until) => [until]));
    });

    it("confirms nothing when the ticket ends, or a newer code is asked for, while Verify answers", async () => {
      freeze();
      const ended = await walkIn();
      expect((await start(ended.id)).status).toBe(202);
      await runAfterTasks();
      checkAnswer = async () => {
        await db.queueEntry.update({ where: { id: ended.id }, data: { status: "CANCELLED" } });
        return new Response(JSON.stringify({ status: "approved" }), { status: 200 });
      };
      expect(await answer(await check(ended.id))).toEqual({ status: 409, code: "ENTRY_NOT_ACTIVE" });
      expect(await confirmedAt(ended.id)).toBeNull();

      const renewed = await walkIn();
      expect((await start(renewed.id)).status).toBe(202);
      await runAfterTasks();
      later(61_000);
      checkAnswer = async () => {
        expect((await start(renewed.id)).status).toBe(202);
        return new Response(JSON.stringify({ status: "approved" }), { status: 200 });
      };
      expect(await answer(await check(renewed.id))).toEqual(EXPIRED);
      expect(await confirmedAt(renewed.id)).toBeNull();
    });

    it("sends no code for a row closed, or whose ticket is gone, before the after-response step", async () => {
      const entry = await walkIn();
      expect((await start(entry.id)).status).toBe(202);
      // Deleting the ticket keeps the row the caps count, and sends nothing.
      await db.queueEntry.delete({ where: { id: entry.id } });
      await runAfterTasks();
      expect(verifyStarts()).toBe(0);
      const kept = await db.phoneVerification.findMany({ where: { phoneHash: recipientHash(entry.phoneNumber) } });
      expect(kept).toHaveLength(1);
      expect(kept[0]).toMatchObject({ queueEntryId: null, organizationId: id("org"), sendStatus: "RESERVED" });
    });

    it("answers 503 while Verify isn't configured, and writes nothing", async () => {
      vi.stubEnv("TWILIO_VERIFY_SERVICE_SID", "");
      const entry = await walkIn();
      for (const res of [await start(entry.id), await check(entry.id)]) {
        expect(await answer(res)).toEqual({ status: 503, code: "PHONE_VERIFICATION_UNAVAILABLE" });
      }
      expect(await rows(entry.id)).toEqual([]);
    });

    it("the sweep nulls an expired row's phone and deletes it after 48 hours", async () => {
      // The sweep covers the whole table and other suites run it too, so the clock stays real and only
      // this test's row is made older. A past clock would let their sweeps take the row early; a sweep
      // on a future one would take their live rows (QM-229).
      const age = (ms: number) => {
        const createdAt = new Date(Date.now() - ms);
        return db.phoneVerification.updateMany({
          where: { queueEntryId: entry.id },
          data: { createdAt, expiresAt: new Date(createdAt.getTime() + PHONE_VERIFICATION_TTL_MS) },
        });
      };
      const entry = await walkIn();
      const beside = await walkIn();
      for (const ticket of [entry, beside]) expect((await start(ticket.id)).status).toBe(202);
      await sweepPhoneVerifications(db);
      expect((await rows(entry.id))[0]).toMatchObject({ phone: entry.phoneNumber });

      await age(PHONE_VERIFICATION_TTL_MS + 60_000);
      await sweepPhoneVerifications(db);
      expect((await rows(entry.id))[0]).toMatchObject({ phone: null });

      await age(48 * 60 * 60_000 + 1000);
      await sweepPhoneVerifications(db);
      expect(await rows(entry.id)).toEqual([]);
      expect((await rows(beside.id))[0]).toMatchObject({ phone: beside.phoneNumber });
    });
  });

  it("confirms nothing if the ticket's phone changed while Verify answered", async () => {
    const entry = await walkIn();
    expect((await start(entry.id)).status).toBe(202);
    await runAfterTasks();
    checkAnswer = async () => {
      await db.queueEntry.update({ where: { id: entry.id }, data: { phoneNumber: newPhone() } });
      return new Response(JSON.stringify({ status: "approved" }), { status: 200 });
    };
    expect(await answer(await check(entry.id))).toEqual(EXPIRED);
    expect(await confirmedAt(entry.id)).toBeNull();
  });

  describe("who may start or check a code, and for which ticket", () => {
    it("answers staff without access to the location like an unknown ticket, on both routes", async () => {
      const entry = await walkIn();
      const unknown = await start(id("nosuch"));
      const unknownBody = await unknown.json();
      expect(unknown.status).toBe(404);
      for (const who of [rival, elsewhere]) {
        const refused = await start(entry.id, who);
        expect(refused.status).toBe(404);
        expect(await refused.json()).toEqual(unknownBody);
        expect(await answer(await check(entry.id, who))).toEqual(NOT_FOUND);
      }
      expect(await rows(entry.id)).toEqual([]);

      // A code the clinic's own desk started can't be checked by another clinic either.
      expect((await start(entry.id)).status).toBe(202);
      await runAfterTasks();
      expect(await answer(await check(entry.id, rival))).toEqual(NOT_FOUND);
      expect(verifyChecks()).toBe(0);
      expect((await rows(entry.id))[0]!.checkCount).toBe(0);
      expect(await confirmedAt(entry.id)).toBeNull();
    });

    it("refuses visitors, and lets the owner and an assigned operator work", async () => {
      const entry = await walkIn();
      expect((await start(entry.id, visitor)).status).toBe(403);
      expect((await check(entry.id, visitor)).status).toBe(403);
      expect((await start(entry.id, owner)).status).toBe(202);
      await runAfterTasks();
      expect((await check(entry.id, operator)).status).toBe(200);
    });

    it("refuses an operator removed from the location", async () => {
      const entry = await walkIn({}, "loc2");
      await db.locationOperator.updateMany({ where: { userId: elsewhere.sub }, data: { isActive: false } });
      try {
        expect(await answer(await start(entry.id, elsewhere))).toEqual(NOT_FOUND);
      } finally {
        await db.locationOperator.updateMany({ where: { userId: elsewhere.sub }, data: { isActive: true } });
      }
    });

    it("answers an online ticket like an unknown one: its alerts go to the account's own phone", async () => {
      const entry = await walkIn({ entryType: "ONLINE", userId: visitor.sub });
      expect(await answer(await start(entry.id))).toEqual(NOT_FOUND);
      expect(await answer(await check(entry.id))).toEqual(NOT_FOUND);
    });

    it.each([
      ["has no consent", { smsConsent: false }, "WALK_IN_ALERTS_OFF"],
      ["has no phone", { phoneNumber: "" }, "WALK_IN_ALERTS_OFF"],
      ["has a phone that isn't an Indian mobile", { phoneNumber: "+14155551234" }, "WALK_IN_ALERTS_OFF"],
      ["was called already", { status: "IN_PROGRESS" }, "ENTRY_NOT_ACTIVE"],
      ["has ended", { status: "COMPLETED" }, "ENTRY_NOT_ACTIVE"],
      ["is from an earlier day", { queueDate: new Date("2026-01-01T00:00:00.000Z") }, "ENTRY_NOT_ACTIVE"],
      ["is confirmed already", { phoneVerifiedAt: new Date() }, "PHONE_ALREADY_CONFIRMED"],
    ] as Array<[string, Partial<EntryData>, string]>)("sends no code for a ticket that %s", async (_case, overrides, code) => {
      const entry = await walkIn(overrides);
      expect(await answer(await start(entry.id))).toEqual({ status: 409, code });
      expect(await rows(entry.id)).toEqual([]);
      expect(await answer(await check(entry.id))).toEqual({ status: 409, code });
    });

    it("sends no code for a clinic that isn't approved (QM-81)", async () => {
      const entry = await walkIn({}, "pendingloc");
      const pendingOwner: Staff = { sub: owner.sub, role: "SERVICE_PROVIDER", organizationId: id("pendingorg") };
      expect(await answer(await start(entry.id, pendingOwner))).toEqual({ status: 409, code: "CLINIC_NOT_APPROVED" });
      expect(await rows(entry.id)).toEqual([]);
    });
  });

  describe("caps", () => {
    it("allows 3 starts per ticket, a minute apart, whatever became of them", async () => {
      freeze();
      const entry = await walkIn();
      expect((await start(entry.id)).status).toBe(202);
      later(20_000);
      const early = await start(entry.id);
      expect(early.status).toBe(429);
      expect(await early.json()).toMatchObject({ error: { code: "RATE_LIMITED", details: { limit: "COOLDOWN", retryAfterSeconds: 40 } } });
      for (let i = 0; i < 2; i++) {
        later(61_000);
        expect((await start(entry.id)).status).toBe(202);
      }
      later(61_000);
      const fourth = await start(entry.id);
      expect(fourth.status).toBe(429);
      const body = (await fourth.json()) as { error: { code: string; details: Record<string, unknown> } };
      expect(body.error).toMatchObject({ code: "RATE_LIMITED", details: { limit: "TICKET" } });
      // Waiting doesn't help, so no time is promised.
      expect(body.error.details).not.toHaveProperty("retryAfterSeconds");
      expect(await rows(entry.id)).toHaveLength(3);
    });

    it("allows an organization 50 starts a day by default, across its locations and staff, and no other's", async () => {
      const spent = await walkIn();
      await db.phoneVerification.createMany({
        data: Array.from({ length: 49 }, (_, n) => ({
          purpose: "WALK_IN" as const,
          organizationId: id("org"),
          phoneHash: `${run}_${n}`,
          sendStatus: "SENT" as const,
          expiresAt: new Date(),
          createdAt: new Date(Date.now() - 60 * 60_000),
        })),
      });
      expect((await start(spent.id)).status).toBe(202);
      const blocked = await start((await walkIn({}, "loc2")).id, owner);
      expect(blocked.status).toBe(429);
      expect(await blocked.json()).toMatchObject({
        error: { code: "RATE_LIMITED", details: { limit: "ORGANIZATION", retryAfterSeconds: expect.any(Number) } },
      });
      expect((await start((await walkIn({}, "rivalloc")).id, rival)).status).toBe(202);
    });

    it("counts from committed rows, so a restarted API still refuses", async () => {
      vi.stubEnv("OTP_CAP_DESK_ORGANIZATION_DAY", "1");
      expect((await start((await walkIn()).id)).status).toBe(202);
      const fresh = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
      extraClients.push(fresh);
      resetRateLimiterForTests();
      resetSendCapStateForTests();
      vi.spyOn(prismaModule, "getPrisma").mockReturnValue(fresh);
      expect((await start((await walkIn()).id)).status).toBe(429);
    });

    it("holds under concurrency: per organization, and per ticket", async () => {
      vi.stubEnv("OTP_CAP_DESK_ORGANIZATION_DAY", "3");
      const tickets = await Promise.all(Array.from({ length: 10 }, () => walkIn()));
      const statuses = await Promise.all(tickets.map(async (t) => (await start(t.id)).status));
      expect(statuses.filter((s) => s === 202)).toHaveLength(3);
      expect(statuses.filter((s) => s === 429)).toHaveLength(7);

      vi.stubEnv("OTP_CAP_DESK_ORGANIZATION_DAY", "1000");
      const one = await walkIn();
      const same = await Promise.all(Array.from({ length: 6 }, async () => (await start(one.id)).status));
      expect(same.filter((s) => s === 202)).toHaveLength(1);
      expect(await rows(one.id)).toHaveLength(1);
    });

    it("shares the per-phone cap with account codes, and answers a suppressed start like a sent one", async () => {
      vi.stubEnv("OTP_CAP_PHONE_DAY", "2");
      const shared = newPhone();
      const byAccount = await accountStartPost(
        new Request("http://localhost/api/v1/auth/phone/verify/start", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: await bearer(visitor) },
          body: JSON.stringify({ phone: shared }),
        }),
      );
      expect(byAccount.status).toBe(202);
      expect((await start((await walkIn({ phoneNumber: shared })).id)).status).toBe(202);
      await runAfterTasks();
      expect(verifyStarts()).toBe(2);

      const suppressed = await walkIn({ phoneNumber: shared });
      const res = await start(suppressed.id);
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual(ACCEPTED);
      await runAfterTasks();
      expect(verifyStarts()).toBe(2);
      expect((await rows(suppressed.id))[0]).toMatchObject({ sendStatus: "SUPPRESSED", errorCode: "PHONE_CAP", phone: null });
      // Checks answer as for a mistyped code, then as a used-up one, without asking Verify.
      for (let i = 0; i < 5; i++) expect(await answer(await check(suppressed.id))).toEqual(INCORRECT);
      expect(await answer(await check(suppressed.id))).toEqual(EXPIRED);
      expect(verifyChecks()).toBe(0);
      expect(await confirmedAt(suppressed.id)).toBeNull();
    });

    it("shares the global cap, silently", async () => {
      vi.stubEnv("OTP_CAP_GLOBAL_DAY", "0");
      const entry = await walkIn();
      const res = await start(entry.id);
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual(ACCEPTED);
      expect((await rows(entry.id))[0]).toMatchObject({ sendStatus: "SUPPRESSED", errorCode: "GLOBAL_CAP", phone: null });
    });
  });

  describe("alerts", () => {
    it("a walk-in with consent and no code sends nothing; one with a confirmed code sends once", async () => {
      const unconfirmed = await walkIn();
      const confirmed = await walkIn();
      expect((await start(confirmed.id)).status).toBe(202);
      await runAfterTasks();
      expect((await check(confirmed.id)).status).toBe(200);

      const sent = textProviders();
      await callTicket(unconfirmed.id, sent);
      expect(sent.sendSms).not.toHaveBeenCalled();
      expect(sent.sendWhatsApp).not.toHaveBeenCalled();
      expect(await db.notificationLog.count({ where: { queueEntryId: unconfirmed.id } })).toBe(0);

      await callTicket(confirmed.id, sent);
      // Undone and called again: still one text.
      await db.queueEntry.update({ where: { id: confirmed.id }, data: { status: "NOTIFIED" } });
      await callTicket(confirmed.id, sent);
      expect(sent.sendSms).toHaveBeenCalledTimes(1);
      expect(sent.sendSms.mock.calls[0]![0].phoneNumber).toBe(confirmed.phoneNumber);
      expect(sent.sendWhatsApp).not.toHaveBeenCalled();
      expect(sent.sendPush).not.toHaveBeenCalled();
    });

    it("a started but unconfirmed code still sends no alert", async () => {
      const entry = await walkIn();
      expect((await start(entry.id)).status).toBe(202);
      await runAfterTasks();
      const sent = textProviders();
      await callTicket(entry.id, sent);
      expect(sent.sendSms).not.toHaveBeenCalled();
    });

    it("tells a confirmed walk-in its turn is near, and an unconfirmed one nothing", async () => {
      await db.queueEntry.updateMany({ where: { locationId: id("rivalloc") }, data: { status: "COMPLETED" } });
      for (const phoneVerifiedAt of [null, new Date()]) {
        const entry = await walkIn({ phoneVerifiedAt }, "rivalloc");
        const sent = textProviders();
        await dispatchTurnApproachingNotifications(db, id("rivalloc"), queueDate, sent);
        expect(sent.sendSms).toHaveBeenCalledTimes(phoneVerifiedAt ? 1 : 0);
        await db.queueEntry.update({ where: { id: entry.id }, data: { status: "COMPLETED" } });
      }
    });

    it("a walk-in already near the front when it confirms gets the 'turn is near' text then, once", async () => {
      await db.queueEntry.updateMany({ where: { locationId: id("rivalloc") }, data: { status: "COMPLETED" } });
      const entry = await walkIn({}, "rivalloc");
      // Its own admission claims it, before the desk can confirm the phone.
      const sent = textProviders();
      expect((await dispatchTurnApproachingNotifications(db, id("rivalloc"), queueDate, sent)).entryIds).toEqual([entry.id]);
      expect(sent.sendSms).not.toHaveBeenCalled();
      const texts = () =>
        db.notificationLog.findMany({ where: { queueEntryId: entry.id }, select: { kind: true, channel: true, status: true } });
      expect(await texts()).toEqual([]);

      expect((await start(entry.id, rival)).status).toBe(202);
      await runAfterTasks();
      expect((await check(entry.id, rival)).status).toBe(200);
      expect(await texts()).toEqual([]); // after the response
      await runAfterTasks();
      expect(await texts()).toMatchObject([{ kind: "APPROACHING", channel: "SMS" }]);

      await dispatchMissedApproachingText(db, entry.id, sent);
      expect(sent.sendSms).not.toHaveBeenCalled();
      expect(await texts()).toHaveLength(1);
    });

    it("stops with the consent, though the phone was confirmed", async () => {
      const entry = await walkIn({ phoneVerifiedAt: new Date(), smsConsent: false });
      const sent = textProviders();
      await callTicket(entry.id, sent);
      expect(sent.sendSms).not.toHaveBeenCalled();
    });
  });

  it("stores consent from the walk-in form, and shows the desk which walk-ins still need a code", async () => {
    await db.queueEntry.updateMany({ where: { locationId: id("loc") }, data: { status: "COMPLETED" } });
    const add = async (body: Record<string, unknown>) => {
      const res = await walkInPost(
        new Request("http://localhost/api/v1/queue/walk-in", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: await bearer(operator) },
          body: JSON.stringify({ locationId: id("loc"), patientName: "Asha", ...body }),
        }),
      );
      expect(res.status).toBe(201);
      return ((await res.json()) as { entry: { id: string; smsConsent: boolean } }).entry;
    };
    // The token numbers the route allocates must follow the ones this file made by hand.
    const agreed = await add({ phoneNumber: newPhone(), smsConsent: true });
    const declined = await add({ phoneNumber: newPhone() });
    const foreign = await add({ phoneNumber: "+14155551234", smsConsent: true });
    dropAfterTasks();
    expect([agreed.smsConsent, declined.smsConsent, foreign.smsConsent]).toEqual([true, false, false]);

    const live = async () => {
      const res = await liveGet(
        new Request(`http://localhost/api/v1/queue/live?locationId=${id("loc")}`, { headers: { Authorization: await bearer(operator) } }),
      );
      const body = LiveQueueResponseSchema.parse(await res.json());
      expect(JSON.stringify(body)).not.toContain(stem.slice(3));
      return new Map(body.entries.map((e) => [e.id, e.phoneConfirmed]));
    };
    const before = await live();
    expect(before.get(agreed.id)).toBe(false);
    expect(before.get(declined.id)).toBeUndefined();
    expect(before.get(foreign.id)).toBeUndefined();

    expect((await start(agreed.id)).status).toBe(202);
    await runAfterTasks();
    expect((await check(agreed.id)).status).toBe(200);
    expect((await live()).get(agreed.id)).toBe(true);
  });
});
