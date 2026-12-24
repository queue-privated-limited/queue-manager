import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import { dispatchCalledNotification } from "@/lib/notifications/dispatcher";
import type { NotificationProviders } from "@/lib/notifications/providers";
import * as prismaModule from "@/lib/prisma";
import { getLocationQueueDate } from "@/lib/queue/date";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { uniqueIndianMobile } from "@/test/phones";
import { testDatabaseUrl } from "@/test/testDatabase";
import { PATCH as alertsPatch } from "./[id]/alerts/route";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));

/**
 * QM-75 against a real Postgres: once a visitor turns SMS alerts off on their ticket, the
 * dispatcher, which reads the ticket's consent when it sends, texts nothing more for it; push to
 * their own account still goes. Turned back on, SMS goes again. Each change leaves one audit row,
 * without the phone number.
 * Runs only when TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm75${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
// A number of this run only: QM-213 caps texts per phone across the whole test database.
const PHONE = uniqueIndianMobile();
const ASHA_PHONE = uniqueIndianMobile();

describe.skipIf(!url)("ticket alert consent reaches the dispatcher (QM-75)", () => {
  let db: PrismaClient;
  const calledAt = new Date("2026-12-18T10:00:00.000Z");

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-75 Clinic", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.user.create({
      data: { id: id("rohit"), name: "Rohit", email: `${id("rohit")}@qm75.example`, passwordHash: "x", role: "USER", phone: PHONE },
    });
    // QM-214: text alerts go to the account's verified phone, read at send time; an insert can't start verified.
    await db.user.update({ where: { id: id("rohit") }, data: { phoneVerifiedAt: new Date() } });
    await db.serviceLocation.create({
      data: { id: id("loc"), organizationId: id("org"), name: "QM-75 OPD", timezone: "Asia/Kolkata", notifyThreshold: 0 },
    });
    const ticket = (name: string, tokenNumber: number, smsConsent: boolean) => ({
      id: id(name),
      locationId: id("loc"),
      userId: id("rohit"),
      patientName: "Rohit",
      phoneNumber: PHONE,
      smsConsent,
      tokenNumber,
      queueDate: getLocationQueueDate("Asia/Kolkata"),
      status: "IN_PROGRESS" as const,
      calledAt,
    });
    await db.queueEntry.createMany({ data: [ticket("off", 1, true), ticket("on", 2, false)] });
    // QM-223: an account whose valid phone was never verified, with one ticket alerting and one not.
    await db.user.create({
      data: { id: id("asha"), name: "Asha", email: `${id("asha")}@qm75.example`, passwordHash: "x", role: "USER", phone: ASHA_PHONE },
    });
    const ashaTicket = (name: string, tokenNumber: number, smsConsent: boolean) => ({
      ...ticket(name, tokenNumber, smsConsent),
      userId: id("asha"),
      patientName: "Asha",
      phoneNumber: ASHA_PHONE,
      status: "WAITING" as const,
      calledAt: null,
    });
    await db.queueEntry.createMany({
      data: [ashaTicket("asha_on", 4, false), ashaTicket("asha_off", 5, true), ashaTicket("asha_verified", 6, false)],
    });
  });

  afterAll(async () => {
    if (!db) return;
    await db.auditLog.deleteMany({ where: { entityId: { startsWith: run } } });
    await db.notificationLog.deleteMany({ where: { queueEntryId: { startsWith: run } } });
    await db.queueEntry.deleteMany({ where: { id: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
  });

  const providers = () =>
    ({
      sendPush: vi.fn().mockResolvedValue({ ok: true, providerMessageId: "push_1" }),
      sendSms: vi.fn().mockResolvedValue({ ok: true, providerMessageId: "sms_1" }),
      sendWhatsApp: vi.fn().mockResolvedValue({ ok: true, providerMessageId: "wa_1" }),
    }) as unknown as NotificationProviders & Record<"sendPush" | "sendSms" | "sendWhatsApp", ReturnType<typeof vi.fn>>;

  async function setAlerts(entry: string, smsConsent: boolean, who = "rohit") {
    const { token } = await signAccessToken({ sub: id(who), email: `${id(who)}@qm75.example`, role: "USER" });
    return alertsPatch(
      new Request(`http://localhost/api/v1/queue/${id(entry)}/alerts`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ smsConsent }),
      }),
      { params: Promise.resolve({ id: id(entry) }) },
    );
  }

  it("sends no SMS or WhatsApp once the visitor turns alerts off, and still sends push", async () => {
    const res = await setAlerts("off", false);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ entry: { id: id("off"), smsConsent: false } });

    const sent = providers();
    await dispatchCalledNotification(db, id("off"), calledAt, sent);
    expect(sent.sendSms).not.toHaveBeenCalled();
    expect(sent.sendWhatsApp).not.toHaveBeenCalled();
    expect(sent.sendPush).toHaveBeenCalledTimes(1);
    const logged = await db.notificationLog.findMany({ where: { queueEntryId: id("off") } });
    expect(logged.map((l) => l.channel)).toEqual(["PUSH"]);
  });

  it("sends SMS again once the visitor turns alerts back on", async () => {
    expect((await setAlerts("on", true)).status).toBe(200);
    const sent = providers();
    await dispatchCalledNotification(db, id("on"), calledAt, sent);
    expect(sent.sendSms).toHaveBeenCalledTimes(1);
  });

  it("audits each change once, without the phone number", async () => {
    // Its own ticket, so it doesn't depend on the tests above.
    await db.queueEntry.create({
      data: {
        id: id("audit"),
        locationId: id("loc"),
        userId: id("rohit"),
        patientName: "Rohit",
        phoneNumber: PHONE,
        smsConsent: true,
        tokenNumber: 3,
        queueDate: getLocationQueueDate("Asia/Kolkata"),
        status: "WAITING",
      },
    });
    expect((await setAlerts("audit", false)).status).toBe(200);
    // A repeat changes nothing and adds no row.
    expect((await setAlerts("audit", false)).status).toBe(200);
    expect((await setAlerts("audit", true)).status).toBe(200);
    const audits = await db.auditLog.findMany({
      where: { entityId: id("audit"), action: "QUEUE_ALERTS_CONSENT_CHANGED" },
    });
    // Two rows, one per change; compared without relying on createdAt's millisecond order.
    expect(audits).toHaveLength(2);
    expect(audits.map((a) => [a.actorId, a.metadata])).toEqual(
      expect.arrayContaining([
        [id("rohit"), { locationId: id("loc"), channels: ["SMS", "WHATSAPP"], smsConsent: false }],
        [id("rohit"), { locationId: id("loc"), channels: ["SMS", "WHATSAPP"], smsConsent: true }],
      ]),
    );
    expect(JSON.stringify(audits)).not.toContain(PHONE.slice(3));
  });

  // QM-223, ADR-008 decision 4: alerts go only to a verified phone, so turning them on needs one.
  it("refuses to turn alerts on for an unverified phone, storing and auditing nothing", async () => {
    const res = await setAlerts("asha_on", true, "asha");
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("PHONE_NOT_VERIFIED");
    const stored = await db.queueEntry.findUniqueOrThrow({ where: { id: id("asha_on") }, select: { smsConsent: true } });
    expect(stored.smsConsent).toBe(false);
    expect(await db.auditLog.count({ where: { entityId: id("asha_on") } })).toBe(0);
  });

  it("turns alerts off for an unverified phone: withdrawing consent is never refused", async () => {
    const res = await setAlerts("asha_off", false, "asha");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ entry: { id: id("asha_off"), smsConsent: false } });
  });

  it("turns alerts on once the same phone is verified", async () => {
    // Its own ticket, so it doesn't depend on the refusal above. Runs last: Asha stays verified.
    await db.user.update({ where: { id: id("asha") }, data: { phoneVerifiedAt: new Date() } });
    const res = await setAlerts("asha_verified", true, "asha");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ entry: { id: id("asha_verified"), smsConsent: true } });
  });
});
