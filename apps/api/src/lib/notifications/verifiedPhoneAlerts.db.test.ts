import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
import { getLocationQueueDate } from "@/lib/queue/date";
import { dropAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { dispatchCalledNotification, dispatchTurnApproachingNotifications } from "./dispatcher";
import type { NotificationProviders, TextAlert } from "./providers";
import { resetSendCapStateForTests } from "./sendCaps";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));

/**
 * QM-214, ADR-008 decision 4 against a real Postgres: an online ticket's SMS or WhatsApp alert goes
 * to the account's current verified phone, read when it is sent, never to the number stored on the
 * ticket. An unverified, changed or deleted account phone sends nothing by text (push still goes),
 * and a walk-in gets no text until QM-215's desk code confirms its ticket
 * (`queue/walk-in-phone-code.db.test.ts`).
 * Runs only when TEST_DATABASE_URL names a database prepared by `prisma migrate deploy`; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm214a${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const TZ = "Asia/Kolkata";
const stem = `+918${String(Date.now() % 1e7).padStart(7, "0")}`;
const phone = (n: number) => `${stem}${String(n).padStart(2, "0")}`;
const SUPPRESSED = "NOTIFICATION_SUPPRESSED";

describe.skipIf(!url)("alerts go to the account's verified phone, read at send time (QM-214)", { timeout: 30_000 }, () => {
  let db: PrismaClient;
  const queueDate = getLocationQueueDate(TZ);
  let token = 0;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-214 Clinic", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.serviceLocation.create({
      data: { id: id("loc"), organizationId: id("org"), name: "QM-214 OPD", timezone: TZ, notifyThreshold: 0 },
    });
  });

  afterAll(async () => {
    if (!db) return;
    const entries = await db.queueEntry.findMany({ where: { locationId: id("loc") }, select: { id: true } });
    const entryIds = entries.map((e) => e.id);
    await db.auditLog.deleteMany({ where: { OR: [{ entityId: { in: entryIds } }, { entityId: { startsWith: run } }] } });
    await db.notificationLog.deleteMany({ where: { queueEntryId: { in: entryIds } } });
    await db.queueEntry.deleteMany({ where: { locationId: id("loc") } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  beforeEach(() => {
    dropAfterTasks();
    resetSendCapStateForTests();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const providers = () => {
    const sent = {
      sendPush: vi.fn(async () => ({ ok: true, providerMessageId: "push" })),
      sendSms: vi.fn(async (_alert: TextAlert) => ({ ok: true, providerMessageId: "SM" })),
      sendWhatsApp: vi.fn(async (_alert: TextAlert) => ({ ok: true, providerMessageId: "WA" })),
    };
    return sent as typeof sent & NotificationProviders;
  };

  /** An account; `verified` stamps phoneVerifiedAt after the insert (an insert can't start verified). */
  const account = async (name: string, accountPhone: string | null, verified: boolean) => {
    await db.user.create({
      data: { id: id(name), name, email: `${id(name)}@qm214.example`, passwordHash: "x", role: "USER", phone: accountPhone },
    });
    if (verified) await db.user.update({ where: { id: id(name) }, data: { phoneVerifiedAt: new Date() } });
    return id(name);
  };

  /** A ticket the desk has just called, with consent; `phoneNumber` is what was stored at join. */
  const calledTicket = async (userId: string | null, phoneNumber: string, entryType: "ONLINE" | "WALK_IN" = "ONLINE") =>
    db.queueEntry.create({
      data: {
        locationId: id("loc"),
        userId,
        patientName: "Patient",
        phoneNumber,
        smsConsent: true,
        tokenNumber: ++token,
        queueDate,
        entryType,
        status: "IN_PROGRESS",
        calledAt: new Date(),
      },
      select: { id: true, calledAt: true },
    });

  const reasons = async (entryId: string) =>
    (await db.auditLog.findMany({ where: { action: SUPPRESSED, entityId: entryId } })).map((r) => r.metadata);

  it("texts the account's verified phone, not the number stored on the ticket", async () => {
    const userId = await account("verified", phone(1), true);
    const entry = await calledTicket(userId, phone(2));
    const sent = providers();
    await dispatchCalledNotification(db, entry.id, entry.calledAt!, sent);
    expect(sent.sendSms).toHaveBeenCalledTimes(1);
    expect(sent.sendSms.mock.calls[0]![0].phoneNumber).toBe(phone(1));
  });

  it("sends no text to an unverified account phone, records why, and still pushes", async () => {
    const userId = await account("unverified", phone(3), false);
    const entry = await calledTicket(userId, phone(3));
    const sent = providers();
    await dispatchCalledNotification(db, entry.id, entry.calledAt!, sent);
    expect(sent.sendSms).not.toHaveBeenCalled();
    expect(sent.sendPush).toHaveBeenCalledTimes(1);
    expect(await reasons(entry.id)).toEqual([{ channel: "SMS", kind: "CALLED", reason: "PHONE_NOT_VERIFIED" }]);
    expect(JSON.stringify(await reasons(entry.id))).not.toContain(phone(3).slice(3));
  });

  it("reads the phone when it sends: a change after joining stops texts until the new phone is verified", async () => {
    const userId = await account("changed", phone(4), true);
    const first = await calledTicket(userId, phone(4));
    // The account changes its phone (PATCH /auth/me or any writer): the trigger clears verification.
    await db.user.update({ where: { id: userId }, data: { phone: phone(5) } });
    const sent = providers();
    await dispatchCalledNotification(db, first.id, first.calledAt!, sent);
    expect(sent.sendSms).not.toHaveBeenCalled();

    // Verified again: the next alert on an active ticket reaches the new phone.
    await db.user.update({ where: { id: userId }, data: { phoneVerifiedAt: new Date() } });
    const second = await calledTicket(userId, phone(4));
    await dispatchCalledNotification(db, second.id, second.calledAt!, sent);
    expect(sent.sendSms).toHaveBeenCalledTimes(1);
    expect(sent.sendSms.mock.calls[0]![0].phoneNumber).toBe(phone(5));
  });

  it("applies the same rule to WhatsApp", async () => {
    vi.stubEnv("TEXT_ALERT_CHANNEL", "WHATSAPP");
    const verifiedId = await account("waverified", phone(6), true);
    const unverifiedId = await account("waunverified", phone(7), false);
    const ok = await calledTicket(verifiedId, phone(8));
    const refused = await calledTicket(unverifiedId, phone(7));
    const sent = providers();
    await dispatchCalledNotification(db, ok.id, ok.calledAt!, sent);
    await dispatchCalledNotification(db, refused.id, refused.calledAt!, sent);
    expect(sent.sendWhatsApp).toHaveBeenCalledTimes(1);
    expect(sent.sendWhatsApp.mock.calls[0]![0].phoneNumber).toBe(phone(6));
    expect(sent.sendSms).not.toHaveBeenCalled();
    expect(await reasons(refused.id)).toEqual([{ channel: "WHATSAPP", kind: "CALLED", reason: "PHONE_NOT_VERIFIED" }]);
  });

  it("sends a walk-in with consent no text on either channel: walk-ins fail closed until a desk code (QM-215)", async () => {
    for (const channel of ["SMS", "WHATSAPP"] as const) {
      vi.stubEnv("TEXT_ALERT_CHANNEL", channel);
      const entry = await calledTicket(null, phone(9), "WALK_IN");
      const sent = providers();
      await dispatchCalledNotification(db, entry.id, entry.calledAt!, sent);
      expect(sent.sendSms).not.toHaveBeenCalled();
      expect(sent.sendWhatsApp).not.toHaveBeenCalled();
      expect(await reasons(entry.id)).toEqual([{ channel, kind: "CALLED", reason: "WALK_IN" }]);
    }
  });

  it("sends nothing by text to a deleted account", async () => {
    const userId = await account("deleted", phone(10), true);
    await db.user.update({ where: { id: userId }, data: { deletedAt: new Date() } });
    const entry = await calledTicket(userId, phone(10));
    const sent = providers();
    await dispatchCalledNotification(db, entry.id, entry.calledAt!, sent);
    expect(sent.sendSms).not.toHaveBeenCalled();
  });

  it("uses the same send-time phone for 'your turn is near'", async () => {
    const userId = await account("approaching", phone(11), true);
    const location = id("near");
    await db.serviceLocation.create({ data: { id: location, organizationId: id("org"), name: "QM-214 near", timezone: TZ, notifyThreshold: 1 } });
    await db.queueEntry.create({
      data: { locationId: location, userId, patientName: "P", phoneNumber: phone(12), smsConsent: true, tokenNumber: 1, queueDate, status: "WAITING" },
    });
    const sent = providers();
    await dispatchTurnApproachingNotifications(db, location, queueDate, sent);
    expect(sent.sendSms).toHaveBeenCalledTimes(1);
    expect(sent.sendSms.mock.calls[0]![0].phoneNumber).toBe(phone(11));
    const entries = await db.queueEntry.findMany({ where: { locationId: location }, select: { id: true } });
    await db.auditLog.deleteMany({ where: { entityId: { in: entries.map((e) => e.id) } } });
    await db.notificationLog.deleteMany({ where: { queueEntryId: { in: entries.map((e) => e.id) } } });
    await db.queueEntry.deleteMany({ where: { locationId: location } });
  });
});
