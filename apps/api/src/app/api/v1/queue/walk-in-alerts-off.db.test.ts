import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { LiveQueueResponseSchema, TicketAlertsResponseSchema } from "@qm/shared";
import { PrismaClient } from "../../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import {
  dispatchCalledNotification,
  dispatchMissedApproachingText,
  dispatchTurnApproachingNotifications,
} from "@/lib/notifications/dispatcher";
import type { NotificationProviders } from "@/lib/notifications/providers";
import { recipientHash, resetSendCapStateForTests } from "@/lib/notifications/sendCaps";
import { resetVerifyProviderStateForTests } from "@/lib/notifications/verifyProvider";
import * as prismaModule from "@/lib/prisma";
import { getLocationQueueDate } from "@/lib/queue/date";
import { publishQueueUpdate } from "@/lib/queue/events";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { dropAfterTasks, runAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { PATCH as visitorPatch } from "./[id]/alerts/route";
import { POST as offPost } from "./[id]/alerts/off/route";
import { POST as checkPost } from "./[id]/phone/verify/check/route";
import { POST as startPost } from "./[id]/phone/verify/start/route";
import { GET as liveGet } from "./live/route";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
vi.mock("@/lib/responseFloor", () => ({ holdResponseUntil: vi.fn(async () => undefined) }));
// The sweep covers the whole table; on a shared database it would touch rows of suites beside this one.
vi.mock("@/lib/notifications/sendCaps", async (original) => ({
  ...(await original<typeof import("@/lib/notifications/sendCaps")>()),
  shouldSweepNow: () => false,
}));

/**
 * QM-227 against a real Postgres: staff turn a walk-in's alerts off when the visitor asks. Off only,
 * whatever is in flight at that moment, and only at the ticket's own location.
 * Runs only when TEST_DATABASE_URL names a database prepared by `prisma migrate deploy`; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm227${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const TZ = "Asia/Kolkata";
const stem = `+918${String(Date.now() % 1e7).padStart(7, "0")}`;
let phoneSeq = 10;
const NOT_FOUND = { status: 404, code: "ENTRY_NOT_FOUND" };
const ALERTS_OFF = { status: 409, code: "WALK_IN_ALERTS_OFF" };

type Staff = { sub: string; role: "OPERATOR" | "SERVICE_PROVIDER" | "USER"; organizationId?: string };

describe.skipIf(!url)("turning a walk-in's alerts off at the desk (QM-227)", { timeout: 60_000 }, () => {
  let db: PrismaClient;
  let fetchMock: MockInstance<typeof fetch>;
  let checkAnswer: () => Promise<Response>;
  let token = 0;
  let verifySeq = 0;
  const queueDate = getLocationQueueDate(TZ);

  const owner: Staff = { sub: id("owner"), role: "SERVICE_PROVIDER", organizationId: id("org") };
  const operator: Staff = { sub: id("operator"), role: "OPERATOR" };
  const elsewhere: Staff = { sub: id("elsewhere"), role: "OPERATOR" };
  const rival: Staff = { sub: id("rival"), role: "SERVICE_PROVIDER", organizationId: id("rivalorg") };
  const visitor: Staff = { sub: id("visitor"), role: "USER" };

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    for (const org of ["org", "rivalorg"]) {
      await db.organization.create({ data: { id: id(org), name: org, slug: id(org), reviewStatus: "APPROVED" } });
    }
    for (const [loc, org] of [["loc", "org"], ["loc2", "org"], ["near", "org"], ["rivalloc", "rivalorg"]] as const) {
      await db.serviceLocation.create({ data: { id: id(loc), organizationId: id(org), name: loc, timezone: TZ, notifyThreshold: 0 } });
    }
    for (const staff of [owner, operator, elsewhere, rival, visitor]) {
      await db.user.create({
        data: {
          id: staff.sub,
          name: staff.sub,
          email: `${staff.sub}@qm227.example`,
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
    await db.phoneVerification.deleteMany({ where: { organizationId: { startsWith: run } } });
    await db.auditLog.deleteMany({ where: { OR: [{ entityId: { in: entryIds } }, { actorId: { startsWith: run } }] } });
    await db.notificationLog.deleteMany({ where: { queueEntryId: { in: entryIds } } });
    await db.queueEntry.deleteMany({ where: { id: { in: entryIds } } });
    await db.locationOperator.deleteMany({ where: { locationId: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  beforeEach(() => {
    dropAfterTasks();
    resetRateLimiterForTests();
    resetSendCapStateForTests();
    resetVerifyProviderStateForTests();
    vi.mocked(publishQueueUpdate).mockClear();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC227");
    vi.stubEnv("TWILIO_API_KEY_SID", "SK227");
    vi.stubEnv("TWILIO_API_KEY_SECRET", "key-secret");
    vi.stubEnv("TWILIO_VERIFY_SERVICE_SID", "VA227");
    vi.stubEnv("OTP_CAP_GLOBAL_DAY", "1000000");
    vi.stubEnv("OTP_CAP_DESK_ORGANIZATION_DAY", "1000");
    vi.stubEnv("TEXT_ALERT_CAP_GLOBAL_DAY", "1000000");
    checkAnswer = async () => new Response(JSON.stringify({ status: "approved" }), { status: 200 });
    fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const target = String(input);
      if (target.endsWith("/Verifications")) return new Response(JSON.stringify({ sid: `VE${run}${verifySeq++}`, status: "pending" }), { status: 201 });
      if (target.endsWith("/VerificationCheck")) return checkAnswer();
      throw new Error(`unexpected fetch ${target}`);
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const bearer = async (who: Staff) => `Bearer ${(await signAccessToken({ email: `${who.sub}@qm227.example`, ...who })).token}`;
  const request = async (
    handler: (r: Request, c: { params: Promise<Record<string, string>> }) => Promise<Response>,
    who: Staff,
    entryId: string,
    body?: unknown,
    method = "POST",
  ) =>
    handler(
      new Request("http://localhost/api/v1/queue/x", {
        method,
        headers: { "Content-Type": "application/json", Authorization: await bearer(who) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      { params: Promise.resolve({ id: entryId }) },
    );
  const off = (entryId: string, who: Staff = operator, body?: unknown) => request(offPost, who, entryId, body);
  const start = (entryId: string) => request(startPost, operator, entryId);
  const check = (entryId: string) => request(checkPost, operator, entryId, { code: "123456" });
  const answer = async (res: Response) => ({ status: res.status, code: ((await res.json()) as { error?: { code?: string } }).error?.code });

  type EntryData = Parameters<PrismaClient["queueEntry"]["create"]>[0]["data"];
  const walkIn = (overrides: Partial<EntryData> = {}, loc = "loc") =>
    db.queueEntry.create({
      data: {
        locationId: id(loc),
        patientName: "Walk-in",
        phoneNumber: `${stem}${phoneSeq++}`,
        smsConsent: true,
        phoneVerifiedAt: new Date(),
        tokenNumber: ++token,
        queueDate,
        entryType: "WALK_IN",
        ...overrides,
      } as EntryData,
    });
  const stored = (entryId: string) =>
    db.queueEntry.findUniqueOrThrow({ where: { id: entryId }, select: { smsConsent: true, phoneVerifiedAt: true } });
  const OFF = { smsConsent: false, phoneVerifiedAt: null };
  const consentAudit = (entryId: string) =>
    db.auditLog.findMany({ where: { entityId: entryId, action: "QUEUE_ALERTS_CONSENT_CHANGED" } });
  const providers = () => {
    const sent = {
      sendPush: vi.fn(async () => ({ ok: true, providerMessageId: "push" })),
      sendSms: vi.fn(async () => ({ ok: true, providerMessageId: "SM" })),
      sendWhatsApp: vi.fn(async () => ({ ok: true, providerMessageId: "WA" })),
    };
    return sent as typeof sent & NotificationProviders;
  };

  it("clears the consent and the confirmation, tells the other desks, and is audited without the phone", async () => {
    const entry = await walkIn();
    const res = await off(entry.id);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(TicketAlertsResponseSchema.parse(body)).toEqual({ entry: { id: entry.id, smsConsent: false } });
    expect(body).toEqual({ entry: { id: entry.id, smsConsent: false } });
    expect(await stored(entry.id)).toEqual(OFF);
    expect(publishQueueUpdate).toHaveBeenCalledWith(id("loc"), "status");

    const audit = await consentAudit(entry.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorId: operator.sub,
      entityType: "QueueEntry",
      metadata: { locationId: id("loc"), channels: ["SMS", "WHATSAPP"], smsConsent: false },
    });
    expect(JSON.stringify(audit)).not.toContain(entry.phoneNumber.slice(3));

    const live = await liveGet(
      new Request(`http://localhost/api/v1/queue/live?locationId=${id("loc")}`, { headers: { Authorization: await bearer(operator) } }),
    );
    const row = LiveQueueResponseSchema.parse(await live.json()).entries.find((e) => e.id === entry.id);
    expect(row).toBeDefined();
    expect(row).not.toHaveProperty("phoneConfirmed");
  });

  it("is off only: a body can't turn alerts on, and doing it again changes nothing", async () => {
    const entry = await walkIn();
    expect((await off(entry.id)).status).toBe(200);
    vi.mocked(publishQueueUpdate).mockClear();
    const again = await off(entry.id, owner, { smsConsent: true, phoneConfirmed: true });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ entry: { id: entry.id, smsConsent: false } });
    expect(await stored(entry.id)).toEqual(OFF);
    expect(await consentAudit(entry.id)).toHaveLength(1);
    expect(publishQueueUpdate).not.toHaveBeenCalled();
  });

  it("two desks at once record one change", async () => {
    const entry = await walkIn();
    const both = await Promise.all([off(entry.id), off(entry.id, owner)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(await consentAudit(entry.id)).toHaveLength(1);
  });

  it.each(["IN_PROGRESS", "NO_SHOW", "COMPLETED"] as const)("works on a %s ticket: withdrawing is never refused", async (status) => {
    const entry = await walkIn({ status });
    expect((await off(entry.id)).status).toBe(200);
    expect(await stored(entry.id)).toEqual(OFF);
  });

  it("works while Twilio isn't configured", async () => {
    vi.stubEnv("TWILIO_VERIFY_SERVICE_SID", "");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    const entry = await walkIn();
    expect((await off(entry.id)).status).toBe(200);
    expect(await stored(entry.id)).toEqual(OFF);
  });

  it("no later text goes out: neither 'turn is near' nor 'it's your turn'", async () => {
    const entry = await walkIn({}, "near");
    expect((await off(entry.id, owner)).status).toBe(200);
    const sent = providers();
    expect((await dispatchTurnApproachingNotifications(db, id("near"), queueDate, sent)).entryIds).toEqual([entry.id]);
    await dispatchMissedApproachingText(db, entry.id, sent);
    const calledAt = new Date();
    await db.queueEntry.update({ where: { id: entry.id }, data: { status: "IN_PROGRESS", calledAt } });
    await dispatchCalledNotification(db, entry.id, calledAt, sent);
    expect(sent.sendSms).not.toHaveBeenCalled();
    expect(sent.sendWhatsApp).not.toHaveBeenCalled();
    expect(await db.notificationLog.count({ where: { queueEntryId: entry.id } })).toBe(0);
  });

  it("stops a text already being prepared: turned off after the dispatcher read the ticket", async () => {
    const calledAt = new Date();
    const entry = await walkIn({ status: "IN_PROGRESS", calledAt });
    const sent = providers();
    // The dispatcher's client: its read of the ticket is followed at once by the desk's request.
    const racing = db.$extends({
      query: {
        queueEntry: {
          async findUnique({ args, query }) {
            const read = await query(args);
            expect((await off(entry.id)).status).toBe(200);
            return read;
          },
        },
      },
    }) as unknown as PrismaClient;
    await dispatchCalledNotification(racing, entry.id, calledAt, sent);
    expect(sent.sendSms).not.toHaveBeenCalled();
    expect(await db.notificationLog.count({ where: { queueEntryId: entry.id } })).toBe(0);
    const [suppressed] = await db.auditLog.findMany({ where: { entityId: entry.id, action: "NOTIFICATION_SUPPRESSED" } });
    expect(suppressed?.metadata).toEqual({ channel: "SMS", kind: "CALLED", reason: "CONSENT_WITHDRAWN" });
  });

  describe("codes", () => {
    it("closes the ticket's open code and offers no other", async () => {
      const entry = await walkIn({ phoneVerifiedAt: null });
      expect((await start(entry.id)).status).toBe(202);
      await runAfterTasks();
      expect((await off(entry.id)).status).toBe(200);
      const [row] = await db.phoneVerification.findMany({ where: { queueEntryId: entry.id } });
      expect(row).toMatchObject({ phone: null, verificationSid: null, consumedAt: null, phoneHash: recipientHash(entry.phoneNumber) });
      expect(row!.supersededAt).toBeInstanceOf(Date);
      expect(await answer(await check(entry.id))).toEqual(ALERTS_OFF);
      expect(await answer(await start(entry.id))).toEqual(ALERTS_OFF);
      expect(await stored(entry.id)).toEqual(OFF);
    });

    it("leaves another ticket's code alone, though the number is the same", async () => {
      const phoneNumber = `${stem}${phoneSeq++}`;
      const mine = await walkIn({ phoneNumber, phoneVerifiedAt: null });
      const theirs = await walkIn({ phoneNumber, phoneVerifiedAt: null });
      expect((await start(theirs.id)).status).toBe(202);
      await runAfterTasks();
      expect((await off(mine.id)).status).toBe(200);
      expect((await check(theirs.id)).status).toBe(200);
    });

    it("sends no code asked for just before", async () => {
      const entry = await walkIn({ phoneVerifiedAt: null });
      expect((await start(entry.id)).status).toBe(202);
      expect((await off(entry.id)).status).toBe(200);
      await runAfterTasks();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("a check in flight doesn't turn alerts back on", async () => {
      const entry = await walkIn({ phoneVerifiedAt: null });
      expect((await start(entry.id)).status).toBe(202);
      await runAfterTasks();
      checkAnswer = async () => {
        expect((await off(entry.id)).status).toBe(200);
        return new Response(JSON.stringify({ status: "approved" }), { status: 200 });
      };
      expect(await answer(await check(entry.id))).toEqual(ALERTS_OFF);
      expect(await stored(entry.id)).toEqual(OFF);
    });

    it("turned off right after a code was confirmed, the 'turn is near' text it scheduled doesn't go", async () => {
      const entry = await walkIn({ phoneVerifiedAt: null, status: "NOTIFIED" });
      expect((await start(entry.id)).status).toBe(202);
      await runAfterTasks();
      expect((await check(entry.id)).status).toBe(200);
      expect((await off(entry.id)).status).toBe(200);
      await runAfterTasks();
      expect(await db.notificationLog.count({ where: { queueEntryId: entry.id } })).toBe(0);
    });
  });

  describe("who may", () => {
    it("answers another clinic's staff, and this clinic's elsewhere, like an unknown ticket", async () => {
      const entry = await walkIn();
      const unknown = await off(id("nosuch"));
      expect(unknown.status).toBe(404);
      const unknownBody = await unknown.json();
      for (const who of [rival, elsewhere]) {
        const refused = await off(entry.id, who);
        expect(refused.status).toBe(404);
        expect(await refused.json()).toEqual(unknownBody);
      }
      expect(await stored(entry.id)).toMatchObject({ smsConsent: true, phoneVerifiedAt: expect.any(Date) });
      expect(await consentAudit(entry.id)).toEqual([]);
    });

    it("leaves an online ticket to its visitor, and a walk-in to the desk", async () => {
      const online = await walkIn({ entryType: "ONLINE", userId: visitor.sub, phoneVerifiedAt: null });
      expect(await answer(await off(online.id))).toEqual(NOT_FOUND);
      expect((await stored(online.id)).smsConsent).toBe(true);
      expect((await off(online.id, visitor)).status).toBe(403);
      // The visitor's own switch works as before, and staff can't use it.
      expect((await request(visitorPatch, operator, online.id, { smsConsent: false }, "PATCH")).status).toBe(403);
      expect((await request(visitorPatch, visitor, online.id, { smsConsent: false }, "PATCH")).status).toBe(200);
      const desk = await walkIn();
      expect(await answer(await request(visitorPatch, visitor, desk.id, { smsConsent: false }, "PATCH"))).toEqual(NOT_FOUND);
    });
  });
});
