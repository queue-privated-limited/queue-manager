import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import { dispatchCalledNotification } from "@/lib/notifications/dispatcher";
import type { NotificationProviders } from "@/lib/notifications/providers";
import * as prismaModule from "@/lib/prisma";
import { getLocationQueueDate } from "@/lib/queue/date";
import { uniqueIndianMobile } from "@/test/phones";
import { testDatabaseUrl } from "@/test/testDatabase";
import { GET as notificationsGet } from "./[id]/notifications/route";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));

/**
 * QM-151 against a real Postgres: a send that throws, or a provider answer with text of its own,
 * is stored as a fixed code, and `GET /queue/:id/notifications` answers only fixed codes to the
 * visitor and to staff, even for a row written before the fix with raw text in it. QM-161: neither
 * gets the provider's message id.
 * Runs only when TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const ROHIT_PHONE = uniqueIndianMobile();
const run = `qm151${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const LEAK =
  "connect ECONNREFUSED https://acct:hunter2@push-internal.example.net/v1/send?key=qmfake_9QxH7gLmN0pQrStUvWxYz0123456789abc";
const LEAKED = /hunter2|example\.net|qmfake|ECONNREFUSED/;

describe.skipIf(!url)("failed sends answer fixed error codes (QM-151)", () => {
  let db: PrismaClient;
  const calledAt = new Date("2026-12-11T10:00:00.000Z");

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-151 Clinic", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.user.createMany({
      data: [
        { id: id("owner"), name: "Owner", email: `${id("owner")}@qm151.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
        { id: id("rohit"), name: "Rohit", email: `${id("rohit")}@qm151.example`, passwordHash: "x", role: "USER", phone: ROHIT_PHONE },
      ],
    });
    // QM-214: text alerts go to the account's verified phone, read at send time; an insert can't start verified.
    await db.user.update({ where: { id: id("rohit") }, data: { phoneVerifiedAt: new Date() } });
    await db.serviceLocation.create({
      data: { id: id("loc"), organizationId: id("org"), name: "QM-151 OPD", timezone: "Asia/Kolkata", notifyThreshold: 0 },
    });
    await db.queueEntry.create({
      data: {
        id: id("entry"),
        locationId: id("loc"),
        userId: id("rohit"),
        patientName: "Rohit",
        phoneNumber: ROHIT_PHONE,
        smsConsent: true,
        tokenNumber: 1,
        queueDate: getLocationQueueDate("Asia/Kolkata"),
        status: "IN_PROGRESS",
        calledAt,
      },
    });
    // Rows written before the fix: a thrown error's raw text, and a provider's HTTP status code.
    await db.notificationLog.createMany({
      data: [
        { queueEntryId: id("entry"), kind: "APPROACHING", channel: "PUSH", status: "FAILED", errorMessage: LEAK },
        { queueEntryId: id("entry"), kind: "APPROACHING", channel: "SMS", status: "FAILED", errorMessage: "TWILIO_HTTP_429" },
        // A sent row from before QM-213, when alerts also went by WhatsApp: it has a provider id.
        { queueEntryId: id("entry"), kind: "APPROACHING", channel: "WHATSAPP", status: "SENT", providerMessageId: "wa_1" },
      ],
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
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
  });

  const read = async (sub: string, role: "USER" | "SERVICE_PROVIDER") => {
    const { token } = await signAccessToken({
      sub: id(sub),
      email: `${sub}@qm151.example`,
      role,
      ...(role === "SERVICE_PROVIDER" ? { organizationId: id("org") } : {}),
    });
    const res = await notificationsGet(
      new Request(`http://localhost/api/v1/queue/${id("entry")}/notifications`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: id("entry") }) },
    );
    expect(res.status).toBe(200);
    return res.text();
  };

  it("stores and answers a fixed code, never the error's text, to the visitor and to staff", async () => {
    const providers = {
      sendPush: vi.fn().mockRejectedValue(new Error(LEAK)),
      // A provider that returns text of its own, despite the type.
      sendSms: vi.fn().mockResolvedValue({ ok: false, errorCode: LEAK }),
      sendWhatsApp: vi.fn(),
    } as unknown as NotificationProviders;
    vi.spyOn(console, "error").mockImplementation(() => {});

    await dispatchCalledNotification(db, id("entry"), calledAt, providers);

    const stored = await db.notificationLog.findMany({ where: { queueEntryId: id("entry"), kind: "CALLED" } });
    expect(stored.map((l) => [l.channel, l.status, l.errorMessage]).sort()).toEqual([
      ["PUSH", "FAILED", "SEND_FAILED"],
      ["SMS", "FAILED", "SEND_FAILED"],
    ]);
    expect(JSON.stringify(stored)).not.toMatch(LEAKED);

    for (const text of [await read("rohit", "USER"), await read("owner", "SERVICE_PROVIDER")]) {
      expect(text).not.toMatch(LEAKED);
      const body = JSON.parse(text) as { notifications: Array<{ kind: string; channel: string; errorMessage: string | null }> };
      expect(body.notifications).toHaveLength(5);
      const older = body.notifications.filter((n) => n.kind === "APPROACHING");
      expect(older.map((n) => [n.channel, n.errorMessage])).toEqual(
        expect.arrayContaining([
          ["PUSH", "SEND_FAILED"],
          ["SMS", "PROVIDER_REJECTED"],
        ]),
      );
      expect(text).not.toMatch(/TWILIO|_HTTP_/);
      // QM-161: the sent WhatsApp row stores the provider's message id; neither caller gets it.
      expect(text).not.toMatch(/wa_1|providerMessageId/);
    }
  });
});
