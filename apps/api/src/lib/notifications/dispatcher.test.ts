import { describe, expect, it, vi } from "vitest";
import { dispatchTurnApproachingNotifications } from "./dispatcher";
import type { NotificationProviders } from "./providers";

describe("dispatchTurnApproachingNotifications", () => {
  const queueDate = new Date("2026-12-04T00:00:00.000Z");

  it("notifies WAITING entries within notifyThreshold, skips smsConsent=false for SMS/WhatsApp, and records SENT/FAILED logs", async () => {
    const logCreate = vi.fn().mockResolvedValue({ id: "log_1" });
    const auditCreate = vi.fn().mockResolvedValue({ id: "aud_1" });
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });

    const prisma = {
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          name: "OPD Counter 1",
          notifyThreshold: 1,
        }),
      },
      queueEntry: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "qe_0",
            userId: "u_0",
            patientName: "Active",
            phoneNumber: "+919800000000",
            smsConsent: true,
            tokenNumber: 1,
            status: "IN_PROGRESS",
            notifiedAt: null,
          },
          {
            id: "qe_1",
            userId: "u_1",
            patientName: "Rohit",
            phoneNumber: "+919811111111",
            smsConsent: true,
            tokenNumber: 2,
            status: "WAITING",
            notifiedAt: null,
          },
          {
            id: "qe_2",
            userId: null,
            patientName: "Meera",
            phoneNumber: "+919822222222",
            smsConsent: false,
            tokenNumber: 3,
            status: "WAITING",
            notifiedAt: null,
          },
        ]),
        updateMany,
      },
      notificationLog: { create: logCreate },
      auditLog: { create: auditCreate },
    } as never;

    const providers: NotificationProviders = {
      sendPush: vi.fn().mockResolvedValue({ ok: true, providerMessageId: "push_1" }),
      sendSms: vi.fn().mockResolvedValue({ ok: true, providerMessageId: "sms_1" }),
      sendWhatsApp: vi
        .fn()
        .mockResolvedValue({ ok: false, errorMessage: "WA_RATE_LIMIT" }),
    };

    const summary = await dispatchTurnApproachingNotifications(
      prisma,
      "loc_1",
      queueDate,
      providers,
    );

    expect(summary).toEqual({ notifiedCount: 1, entryIds: ["qe_1"] });
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(providers.sendPush).toHaveBeenCalledTimes(1);
    expect(providers.sendSms).toHaveBeenCalledTimes(1);
    expect(providers.sendWhatsApp).toHaveBeenCalledTimes(1);

    expect(logCreate).toHaveBeenCalledTimes(3);
    expect(logCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        queueEntryId: "qe_1",
        channel: "WHATSAPP",
        status: "FAILED",
        errorMessage: "WA_RATE_LIMIT",
      }),
    });
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "QUEUE_NOTIFIED",
        entityId: "qe_1",
      }),
    });
  });

  it("skips SMS and WhatsApp when smsConsent is false", async () => {
    const logCreate = vi.fn().mockResolvedValue({ id: "log_1" });
    const auditCreate = vi.fn().mockResolvedValue({ id: "aud_1" });

    const prisma = {
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          name: "OPD Counter 1",
          notifyThreshold: 2,
        }),
      },
      queueEntry: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "qe_no_sms",
            userId: "u_1",
            patientName: "NoSms",
            phoneNumber: "+919833333333",
            smsConsent: false,
            tokenNumber: 1,
            status: "WAITING",
            notifiedAt: null,
          },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      notificationLog: { create: logCreate },
      auditLog: { create: auditCreate },
    } as never;

    const providers: NotificationProviders = {
      sendPush: vi.fn().mockResolvedValue({ ok: true, providerMessageId: "push_1" }),
      sendSms: vi.fn(),
      sendWhatsApp: vi.fn(),
    };

    const summary = await dispatchTurnApproachingNotifications(
      prisma,
      "loc_1",
      queueDate,
      providers,
    );

    expect(summary.notifiedCount).toBe(1);
    expect(providers.sendPush).toHaveBeenCalledTimes(1);
    expect(providers.sendSms).not.toHaveBeenCalled();
    expect(providers.sendWhatsApp).not.toHaveBeenCalled();
    expect(logCreate).toHaveBeenCalledTimes(1);
  });

  it("is idempotent when concurrent updateMany claims 0 rows", async () => {
    const logCreate = vi.fn();
    const prisma = {
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          name: "OPD Counter 1",
          notifyThreshold: 2,
        }),
      },
      queueEntry: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "qe_1",
            userId: "u_1",
            patientName: "Rohit",
            phoneNumber: "+919811111111",
            smsConsent: true,
            tokenNumber: 1,
            status: "WAITING",
            notifiedAt: null,
          },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      notificationLog: { create: logCreate },
      auditLog: { create: vi.fn() },
    } as never;

    const providers: NotificationProviders = {
      sendPush: vi.fn(),
      sendSms: vi.fn(),
      sendWhatsApp: vi.fn(),
    };

    const summary = await dispatchTurnApproachingNotifications(
      prisma,
      "loc_1",
      queueDate,
      providers,
    );

    expect(summary).toEqual({ notifiedCount: 0, entryIds: [] });
    expect(providers.sendPush).not.toHaveBeenCalled();
    expect(logCreate).not.toHaveBeenCalled();
  });
});

// QM-70: one slow provider must not hold up the other channels, or the next patient's alerts.
describe("dispatchTurnApproachingNotifications channel fan-out", () => {
  const queueDate = new Date("2026-12-04T00:00:00.000Z");
  const waiting = (id: string, tokenNumber: number) => ({
    id,
    userId: `user_${id}`,
    patientName: id,
    phoneNumber: "+919811111111",
    smsConsent: true,
    tokenNumber,
    status: "WAITING",
    notifiedAt: null,
  });

  it("sends every channel for every entry at once instead of one after another", async () => {
    const logCreate = vi.fn().mockResolvedValue({ id: "log_1" });
    const prisma = {
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({ id: "loc_1", name: "OPD Counter 1", notifyThreshold: 2 }),
      },
      queueEntry: {
        findMany: vi.fn().mockResolvedValue([waiting("qe_1", 1), waiting("qe_2", 2)]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      notificationLog: { create: logCreate },
      auditLog: { create: vi.fn().mockResolvedValue({ id: "aud_1" }) },
    } as never;

    // Push never answers; SMS and WhatsApp answer only when released.
    let release: (result: { ok: boolean; providerMessageId: string }) => void = () => undefined;
    const held = new Promise<{ ok: boolean; providerMessageId: string }>((resolve) => {
      release = resolve;
    });
    const providers: NotificationProviders = {
      sendPush: vi.fn(() => held),
      sendSms: vi.fn(() => held),
      sendWhatsApp: vi.fn(() => held),
    };

    const done = dispatchTurnApproachingNotifications(prisma, "loc_1", queueDate, providers);
    await vi.waitFor(() => {
      expect(providers.sendPush).toHaveBeenCalledTimes(2);
      expect(providers.sendSms).toHaveBeenCalledTimes(2);
      expect(providers.sendWhatsApp).toHaveBeenCalledTimes(2);
    });
    expect(logCreate).not.toHaveBeenCalled();

    release({ ok: true, providerMessageId: "m_1" });
    await expect(done).resolves.toEqual({ notifiedCount: 2, entryIds: ["qe_1", "qe_2"] });
    expect(logCreate).toHaveBeenCalledTimes(6);
  });

  it("records a channel that throws as FAILED without losing the others", async () => {
    const logCreate = vi.fn().mockResolvedValue({ id: "log_1" });
    const prisma = {
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({ id: "loc_1", name: "OPD Counter 1", notifyThreshold: 0 }),
      },
      queueEntry: {
        findMany: vi.fn().mockResolvedValue([waiting("qe_1", 1)]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      notificationLog: { create: logCreate },
      auditLog: { create: vi.fn().mockResolvedValue({ id: "aud_1" }) },
    } as never;
    const providers: NotificationProviders = {
      sendPush: vi.fn().mockRejectedValue(new Error("PUSH_DOWN")),
      sendSms: vi.fn().mockResolvedValue({ ok: true, providerMessageId: "sms_1" }),
      sendWhatsApp: vi.fn().mockResolvedValue({ ok: true, providerMessageId: "wa_1" }),
    };

    await dispatchTurnApproachingNotifications(prisma, "loc_1", queueDate, providers);

    const logged = logCreate.mock.calls.map(([arg]) => [arg.data.channel, arg.data.status, arg.data.errorMessage]);
    expect(logged).toHaveLength(3);
    expect(logged).toContainEqual(["PUSH", "FAILED", "PUSH_DOWN"]);
    expect(logged).toContainEqual(["SMS", "SENT", null]);
    expect(logged).toContainEqual(["WHATSAPP", "SENT", null]);
  });
});

// QM-70: entries are claimed first and sent together, so a claim that fails must not strand the
// entries already marked NOTIFIED without their alerts.
describe("dispatchTurnApproachingNotifications when a claim fails part-way", () => {
  it("still sends the alerts for entries already claimed, then reports the failure", async () => {
    const entry = (id: string, tokenNumber: number) => ({
      id,
      userId: `user_${id}`,
      patientName: id,
      phoneNumber: "",
      smsConsent: false,
      tokenNumber,
      status: "WAITING",
      notifiedAt: null,
    });
    const logCreate = vi.fn().mockResolvedValue({ id: "log_1" });
    const prisma = {
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({ id: "loc_1", name: "OPD Counter 1", notifyThreshold: 2 }),
      },
      queueEntry: {
        findMany: vi.fn().mockResolvedValue([entry("qe_1", 1), entry("qe_2", 2)]),
        updateMany: vi.fn().mockResolvedValueOnce({ count: 1 }).mockRejectedValueOnce(new Error("db gone")),
      },
      notificationLog: { create: logCreate },
      auditLog: { create: vi.fn().mockResolvedValue({ id: "aud_1" }) },
    } as never;
    const providers: NotificationProviders = {
      sendPush: vi.fn().mockResolvedValue({ ok: true, providerMessageId: "push_1" }),
      sendSms: vi.fn(),
      sendWhatsApp: vi.fn(),
    };

    await expect(
      dispatchTurnApproachingNotifications(prisma, "loc_1", new Date("2026-12-04T00:00:00.000Z"), providers),
    ).rejects.toThrow("db gone");

    expect(providers.sendPush).toHaveBeenCalledTimes(1);
    expect(logCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ queueEntryId: "qe_1", channel: "PUSH", status: "SENT" }),
    });
  });
});
