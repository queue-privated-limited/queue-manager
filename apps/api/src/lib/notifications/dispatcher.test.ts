import * as Sentry from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchCalledNotification, dispatchTurnApproachingNotifications } from "./dispatcher";
import type { NotificationProviders } from "./providers";
import { reserveTextAlert, settleTextAlert, type TextAlertOutcome } from "./textAlertGuard";

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));

/** QM-214: the ticket's account, its phone verified: text alerts go to it, read at send time. */
const VERIFIED = { phone: "+919811111111", phoneVerifiedAt: new Date("2026-12-01T00:00:00.000Z"), deletedAt: null };

// QM-213: the guard (caps, destination, walk-ins) runs against Postgres in textAlertCaps.db.test.ts.
// Here it is a seam: each text alert is reserved as `text:<channel>:<entry>` unless a test refuses it.
vi.mock("./textAlertGuard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./textAlertGuard")>()),
  reserveTextAlert: vi.fn(),
  settleTextAlert: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(reserveTextAlert)
    .mockReset()
    .mockImplementation(async (_prisma, req) => ({ ok: true, logId: `text:${req.channel}:${req.queueEntryId}` }));
  vi.mocked(settleTextAlert)
    .mockReset()
    .mockImplementation(async (_prisma, logId) => ({ id: logId }));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** The text rows written over their reservations: [channel, status, errorMessage]. */
const textLogged = () =>
  vi
    .mocked(settleTextAlert)
    .mock.calls.map(([, logId, outcome]: [unknown, string, TextAlertOutcome]) => [logId.split(":")[1], outcome.status, outcome.errorMessage]);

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
          organizationId: "org_1",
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
            entryType: "ONLINE",
            user: VERIFIED,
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
      sendSms: vi.fn().mockResolvedValue({ ok: false, errorCode: "PROVIDER_REJECTED" }),
      sendWhatsApp: vi.fn(),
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
    // QM-213: one text channel per alert, SMS by default; WhatsApp sends nothing until enabled.
    expect(providers.sendWhatsApp).not.toHaveBeenCalled();

    // The SMS is reserved through the guard first, with what its caps are counted by.
    expect(reserveTextAlert).toHaveBeenCalledWith(prisma, {
      queueEntryId: "qe_1",
      kind: "APPROACHING",
      channel: "SMS",
      phoneNumber: "+919811111111",
      userId: "u_1",
      organizationId: "org_1",
      entryType: "ONLINE",
      phoneConfirmed: false,
    });
    expect(textLogged()).toEqual([["SMS", "FAILED", "PROVIDER_REJECTED"]]);
    expect(logCreate).toHaveBeenCalledTimes(1);
    expect(logCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ queueEntryId: "qe_1", kind: "APPROACHING", channel: "PUSH", status: "SENT" }),
      select: { id: true },
    });
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "QUEUE_NOTIFIED",
        entityId: "qe_1",
        metadata: { locationId: "loc_1", positionAhead: 1, channels: ["PUSH", "SMS"] },
      }),
    });
  });

  it("with TEXT_ALERT_CHANNEL=WHATSAPP sends WhatsApp instead of SMS, never both", async () => {
    vi.stubEnv("TEXT_ALERT_CHANNEL", "whatsapp");
    const prisma = {
      serviceLocation: { findFirst: vi.fn().mockResolvedValue({ id: "loc_1", name: "OPD", notifyThreshold: 0, organizationId: "org_1" }) },
      queueEntry: {
        findMany: vi.fn().mockResolvedValue([
          { id: "qe_1", userId: "u_1", phoneNumber: "+919811111111", smsConsent: true, tokenNumber: 1, entryType: "ONLINE", status: "WAITING", notifiedAt: null, user: VERIFIED },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      notificationLog: { create: vi.fn() },
      auditLog: { create: vi.fn().mockResolvedValue({ id: "aud_1" }) },
    } as never;
    const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    const providers: NotificationProviders = {
      sendPush: vi.fn().mockResolvedValue({ ok: true }),
      sendSms: vi.fn(),
      sendWhatsApp: vi.fn().mockRejectedValue(timeout),
    };
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await dispatchTurnApproachingNotifications(prisma, "loc_1", queueDate, providers);
    consoleError.mockRestore();

    expect(providers.sendSms).not.toHaveBeenCalled();
    expect(providers.sendWhatsApp).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reserveTextAlert).mock.calls[0]![1]).toMatchObject({ channel: "WHATSAPP" });
    expect(textLogged()).toEqual([["WHATSAPP", "FAILED", "PROVIDER_TIMEOUT"]]);
  });

  it("sends and logs nothing on a text channel the guard refuses; push still goes", async () => {
    vi.mocked(reserveTextAlert).mockResolvedValue({ ok: false, reason: "PHONE_CAP" });
    const logCreate = vi.fn().mockResolvedValue({ id: "log_1" });
    const auditCreate = vi.fn().mockResolvedValue({ id: "aud_1" });
    const prisma = {
      serviceLocation: { findFirst: vi.fn().mockResolvedValue({ id: "loc_1", name: "OPD", notifyThreshold: 0, organizationId: "org_1" }) },
      queueEntry: {
        findMany: vi.fn().mockResolvedValue([
          { id: "qe_1", userId: "u_1", phoneNumber: "+919811111111", smsConsent: true, tokenNumber: 1, entryType: "ONLINE", status: "WAITING", notifiedAt: null, user: VERIFIED },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      notificationLog: { create: logCreate },
      auditLog: { create: auditCreate },
    } as never;
    const providers: NotificationProviders = {
      sendPush: vi.fn().mockResolvedValue({ ok: true }),
      sendSms: vi.fn(),
      sendWhatsApp: vi.fn(),
    };

    await dispatchTurnApproachingNotifications(prisma, "loc_1", queueDate, providers);

    expect(providers.sendSms).not.toHaveBeenCalled();
    expect(settleTextAlert).not.toHaveBeenCalled();
    expect(logCreate).toHaveBeenCalledTimes(1);
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "QUEUE_NOTIFIED", metadata: { locationId: "loc_1", positionAhead: 0, channels: ["PUSH"] } }),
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
    user: VERIFIED,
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

    // Push and SMS answer only when released.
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
    });
    expect(providers.sendWhatsApp).not.toHaveBeenCalled();
    expect(logCreate).not.toHaveBeenCalled();
    expect(settleTextAlert).not.toHaveBeenCalled();

    release({ ok: true, providerMessageId: "m_1" });
    await expect(done).resolves.toEqual({ notifiedCount: 2, entryIds: ["qe_1", "qe_2"] });
    expect(logCreate).toHaveBeenCalledTimes(2);
    expect(settleTextAlert).toHaveBeenCalledTimes(2);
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
    expect(logged).toEqual([["PUSH", "FAILED", "SEND_FAILED"]]);
    expect(textLogged()).toEqual([["SMS", "SENT", null]]);
  });

  it("fails closed when the reservation itself fails: no SMS, push still logged, the failure reported", async () => {
    vi.mocked(reserveTextAlert).mockRejectedValue(new Error("db gone"));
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
      sendPush: vi.fn().mockResolvedValue({ ok: true }),
      sendSms: vi.fn(),
      sendWhatsApp: vi.fn(),
    };

    await expect(dispatchTurnApproachingNotifications(prisma, "loc_1", queueDate, providers)).rejects.toThrow("db gone");

    expect(providers.sendSms).not.toHaveBeenCalled();
    expect(logCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ channel: "PUSH" }) }));
  });
});

// QM-151: a provider's or a thrown error's own text can name hosts, accounts or tokens, and the
// log row is shown to the visitor and to staff. Only a fixed code is ever stored.
describe("what a failed send stores", () => {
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
    user: VERIFIED,
  });
  const LEAK =
    "connect ECONNREFUSED https://acct:hunter2@push-internal.example.net/v1/send?key=qmfake_9QxH7gLmN0pQrStUvWxYz0123456789abc";

  it("stores a fixed code, never the text of a thrown error or of a provider's answer", async () => {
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
    const providers = {
      sendPush: vi.fn().mockRejectedValue(new Error(LEAK)),
      // A provider that returns text of its own, despite the type.
      sendSms: vi.fn().mockResolvedValue({ ok: false, errorCode: LEAK }),
      sendWhatsApp: vi.fn(),
    } as unknown as NotificationProviders;
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await dispatchTurnApproachingNotifications(prisma, "loc_1", queueDate, providers);
    } finally {
      consoleError.mockRestore();
    }

    const logged = logCreate.mock.calls.map(([arg]) => [arg.data.channel, arg.data.status, arg.data.errorMessage]);
    expect(logged).toEqual([["PUSH", "FAILED", "SEND_FAILED"]]);
    expect(textLogged()).toEqual([["SMS", "FAILED", "SEND_FAILED"]]);
    expect(JSON.stringify([logCreate.mock.calls, vi.mocked(settleTextAlert).mock.calls])).not.toMatch(
      /hunter2|example\.net|qmfake|ECONNREFUSED/,
    );
  });

  // The server log and Sentry get fixed-shape facts only, never an error's text, so no scrubbing
  // rule can miss a credential: quoted, short, lowercase, at any length or any cut.
  it("reports a thrown send to the log and Sentry without any of the error's text", async () => {
    const SECRET = "Zq9Xv7Wp3Lm8";
    const cause = Object.assign(new Error(`connect ECONNREFUSED 10.0.0.7:443 ${SECRET}`), { code: "ECONNREFUSED" });
    const messages = [
      `Authorization: Bearer "${SECRET}"`,
      `Authorization: Basic '${SECRET}'`,
      `authorization= token "${SECRET}"`,
      `Token abcdefghijklmn ${SECRET}`,
      `${"x ".repeat(2045)}api_key=${SECRET}`,
      `${"a".repeat(100_000)}${SECRET}`,
      `call +91 98765 43210 ${SECRET}`,
    ];
    const thrown: unknown[] = [
      ...messages.map((m) => new Error(m)),
      new TypeError("fetch failed", { cause }),
      Object.assign(new Error("x"), { name: `Bearer ${SECRET}`, code: `${SECRET}-not-a-code` }),
      `${SECRET} thrown as a string`,
      // A thrown value whose every inspection throws must still be logged and reported.
      new Proxy({}, { getPrototypeOf: () => { throw new Error(SECRET); }, has: () => { throw new Error(SECRET); } }),
    ];
    const captureMessage = vi.mocked(Sentry.captureMessage);
    captureMessage.mockClear();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const logCreate = vi.fn().mockResolvedValue({ id: "log_1" });
    const prisma = {
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({ id: "loc_1", name: "OPD Counter 1", notifyThreshold: thrown.length }),
      },
      queueEntry: {
        findMany: vi.fn().mockResolvedValue(
          thrown.map((_, i) => ({ ...waiting(`qe_${i}`, i + 1), smsConsent: false })),
        ),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      notificationLog: { create: logCreate },
      auditLog: { create: vi.fn().mockResolvedValue({ id: "aud_1" }) },
    } as never;
    let next = 0;
    const providers = {
      sendPush: vi.fn().mockImplementation(() => Promise.reject(thrown[next++])),
      sendSms: vi.fn(),
      sendWhatsApp: vi.fn(),
    } as unknown as NotificationProviders;

    const started = performance.now();
    let logLines: unknown[][];
    try {
      await dispatchTurnApproachingNotifications(prisma, "loc_1", queueDate, providers);
    } finally {
      logLines = [...consoleError.mock.calls];
      consoleError.mockRestore();
    }
    expect(performance.now() - started).toBeLessThan(500);

    expect(logLines).toHaveLength(thrown.length);
    expect(captureMessage).toHaveBeenCalledTimes(thrown.length);
    const reported = JSON.stringify([logLines, captureMessage.mock.calls, logCreate.mock.calls]);
    for (const fragment of [SECRET, "Zq9X", "abcdefghijklmn", "98765", "10.0.0.7", "Bearer", "api_key"]) {
      expect(reported).not.toContain(fragment);
    }
    // What is reported: the row, channel, code, error class and the system code from the cause.
    expect(captureMessage).toHaveBeenCalledWith("Notification send failed", {
      level: "error",
      tags: {
        notification_log_id: "log_1",
        channel: "PUSH",
        kind: "APPROACHING",
        code: "SEND_FAILED",
        error_name: "TypeError",
        system_code: "ECONNREFUSED",
      },
      fingerprint: ["notification-send", "PUSH", "TypeError"],
    });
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
      select: { id: true },
    });
  });
});

// QM-68: a second message, "it's your turn", once per call, only to the ticket holder.
describe("dispatchCalledNotification", () => {
  const calledAt = new Date("2026-12-09T10:00:00.000Z");
  const calledEntry = (overrides: Record<string, unknown> = {}) => ({
    id: "qe_1",
    userId: "u_1",
    patientName: "Rohit",
    phoneNumber: "+919811111111",
    smsConsent: true,
    tokenNumber: 4,
    entryType: "ONLINE",
    status: "IN_PROGRESS",
    calledAt,
    locationId: "loc_1",
    user: VERIFIED,
    location: { name: "OPD Counter 1", organizationId: "org_1", organization: { deletedAt: null, reviewStatus: "APPROVED" } },
    ...overrides,
  });

  // QM-81: a clinic visitors can't see sends nothing and logs nothing.
  it.each(["PENDING", "REJECTED", "SUSPENDED"])("sends nothing for a %s clinic", async (reviewStatus) => {
    const { prisma, logCreate, auditCreate } = mockPrisma(
      calledEntry({ location: { name: "OPD Counter 1", organization: { deletedAt: null, reviewStatus } } }),
    );
    const providers = okProviders();
    expect(await dispatchCalledNotification(prisma, "qe_1", calledAt, providers)).toEqual({ channels: [] });
    expect(providers.sendPush).not.toHaveBeenCalled();
    expect(providers.sendSms).not.toHaveBeenCalled();
    expect(logCreate).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
  });
  const mockPrisma = (entry: unknown) => {
    const logCreate = vi.fn().mockResolvedValue({ id: "log_1" });
    const auditCreate = vi.fn().mockResolvedValue({ id: "aud_1" });
    const findUnique = vi.fn().mockResolvedValue(entry);
    const prisma = {
      queueEntry: { findUnique },
      notificationLog: { create: logCreate },
      auditLog: { create: auditCreate },
    } as never;
    return { prisma, logCreate, auditCreate, findUnique };
  };
  const okProviders = (): NotificationProviders => ({
    sendPush: vi.fn().mockResolvedValue({ ok: true, providerMessageId: "push_1" }),
    sendSms: vi.fn().mockResolvedValue({ ok: true, providerMessageId: "sms_1" }),
    sendWhatsApp: vi.fn().mockResolvedValue({ ok: true, providerMessageId: "wa_1" }),
  });

  it("sends a CALLED push and one text alert to the ticket's own consented number and logs its kind", async () => {
    const { prisma, logCreate, auditCreate, findUnique } = mockPrisma(calledEntry());
    const providers = okProviders();

    const summary = await dispatchCalledNotification(prisma, "qe_1", calledAt, providers);

    expect(summary.channels).toEqual(["PUSH", "SMS"]);
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "qe_1" } }));
    // QM-129: the text alert has no names at all; push has the location but not the patient.
    const facts = { kind: "CALLED", queueEntryId: "qe_1", tokenNumber: 4, positionAhead: 0 };
    const text = { ...facts, phoneNumber: "+919811111111" };
    expect(providers.sendSms).toHaveBeenCalledWith(text);
    expect(providers.sendWhatsApp).not.toHaveBeenCalled();
    expect(providers.sendPush).toHaveBeenCalledWith({ ...facts, userId: "u_1", locationName: "OPD Counter 1" });
    expect(reserveTextAlert).toHaveBeenCalledWith(prisma, {
      queueEntryId: "qe_1",
      kind: "CALLED",
      channel: "SMS",
      phoneNumber: "+919811111111",
      userId: "u_1",
      organizationId: "org_1",
      entryType: "ONLINE",
      phoneConfirmed: false,
    });
    expect(logCreate).toHaveBeenCalledTimes(1);
    expect(logCreate.mock.calls[0]![0].data).toMatchObject({ queueEntryId: "qe_1", kind: "CALLED", channel: "PUSH", status: "SENT" });
    expect(textLogged()).toEqual([["SMS", "SENT", null]]);
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "QUEUE_CALL_NOTIFIED", entityId: "qe_1" }),
    });
  });

  it("writes no call record when the guard refuses the only channel", async () => {
    vi.mocked(reserveTextAlert).mockResolvedValue({ ok: false, reason: "PHONE_CAP" });
    const { prisma, logCreate, auditCreate } = mockPrisma(calledEntry({ userId: null }));
    const providers = okProviders();

    expect(await dispatchCalledNotification(prisma, "qe_1", calledAt, providers)).toEqual({ channels: [] });
    expect(providers.sendSms).not.toHaveBeenCalled();
    expect(logCreate).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
  });

  // QM-214 (ADR-008 decision 4): the dispatcher itself refuses, before the guard is asked.
  it.each([
    ["a walk-in no desk code confirmed (QM-215)", { userId: null, entryType: "WALK_IN", user: null, phoneVerifiedAt: null }, "WALK_IN"],
    [
      "a confirmed walk-in whose phone isn't an Indian mobile",
      { userId: null, entryType: "WALK_IN", user: null, phoneVerifiedAt: new Date(), phoneNumber: "+14155551234" },
      "DESTINATION_NOT_ALLOWED",
    ],
    // The ticket's own confirmation is a walk-in's: an online ticket still needs the account's.
    ["an online ticket with only a ticket confirmation", { user: { ...VERIFIED, phoneVerifiedAt: null }, phoneVerifiedAt: new Date() }, "PHONE_NOT_VERIFIED"],
    ["an unverified account phone", { user: { ...VERIFIED, phoneVerifiedAt: null } }, "PHONE_NOT_VERIFIED"],
    ["a deleted account", { user: { ...VERIFIED, deletedAt: new Date() } }, "PHONE_NOT_VERIFIED"],
    ["no account", { userId: null, user: null }, "PHONE_NOT_VERIFIED"],
    ["an account phone that isn't an Indian mobile", { user: { ...VERIFIED, phone: "+14155551234" } }, "DESTINATION_NOT_ALLOWED"],
  ])("texts nothing for %s, and records why without the number", async (_case, overrides, reason) => {
    const { prisma, auditCreate } = mockPrisma(calledEntry(overrides));
    const providers = okProviders();

    await dispatchCalledNotification(prisma, "qe_1", calledAt, providers);
    expect(reserveTextAlert).not.toHaveBeenCalled();
    expect(providers.sendSms).not.toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalledWith({
      data: {
        actorId: null,
        action: "NOTIFICATION_SUPPRESSED",
        entityType: "QueueEntry",
        entityId: "qe_1",
        metadata: { channel: "SMS", kind: "CALLED", reason },
      },
    });
  });

  it("texts a walk-in's own number once a desk code confirmed it (QM-215)", async () => {
    const walkIn = { userId: null, entryType: "WALK_IN", user: null, phoneNumber: "+919800000000", phoneVerifiedAt: new Date() };
    const { prisma } = mockPrisma(calledEntry(walkIn));
    const providers = okProviders();
    await dispatchCalledNotification(prisma, "qe_1", calledAt, providers);
    expect(vi.mocked(providers.sendSms).mock.calls[0]![0]).toMatchObject({ phoneNumber: "+919800000000" });
    expect(vi.mocked(reserveTextAlert).mock.calls[0]![1]).toMatchObject({ entryType: "WALK_IN", phoneConfirmed: true });
  });

  it("texts the account's verified phone, never the number stored on the ticket", async () => {
    const { prisma } = mockPrisma(calledEntry({ phoneNumber: "+919800000000", user: { ...VERIFIED, phone: "+919822222222" } }));
    const providers = okProviders();
    await dispatchCalledNotification(prisma, "qe_1", calledAt, providers);
    expect(vi.mocked(providers.sendSms).mock.calls[0]![0]).toMatchObject({ phoneNumber: "+919822222222" });
    expect(vi.mocked(reserveTextAlert).mock.calls[0]![1]).toMatchObject({ phoneNumber: "+919822222222" });
  });

  it("texts nobody without consent or without a number; push still goes to the holder's account", async () => {
    for (const entry of [calledEntry({ smsConsent: false }), calledEntry({ entryType: "WALK_IN", phoneNumber: "" })]) {
      const { prisma } = mockPrisma(entry);
      const providers = okProviders();
      expect((await dispatchCalledNotification(prisma, "qe_1", calledAt, providers)).channels).toEqual(["PUSH"]);
      expect(providers.sendSms).not.toHaveBeenCalled();
      expect(providers.sendWhatsApp).not.toHaveBeenCalled();
    }

    // A walk-in without consent: no account, nothing to send, nothing logged.
    const { prisma, logCreate, auditCreate } = mockPrisma(calledEntry({ userId: null, smsConsent: false }));
    const providers = okProviders();
    expect((await dispatchCalledNotification(prisma, "qe_1", calledAt, providers)).channels).toEqual([]);
    expect(providers.sendPush).not.toHaveBeenCalled();
    expect(logCreate).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it("sends nothing for a call that was undone or replaced by a newer call before it ran", async () => {
    for (const entry of [
      calledEntry({ status: "NOTIFIED" }),
      calledEntry({ calledAt: new Date("2026-12-09T10:05:00.000Z") }),
      null,
    ]) {
      const { prisma, logCreate } = mockPrisma(entry);
      const providers = okProviders();
      expect((await dispatchCalledNotification(prisma, "qe_1", calledAt, providers)).channels).toEqual([]);
      expect(providers.sendSms).not.toHaveBeenCalled();
      expect(providers.sendPush).not.toHaveBeenCalled();
      expect(logCreate).not.toHaveBeenCalled();
    }
  });

  it("with SMS and WhatsApp not configured, sends no message and does not fail", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    vi.stubEnv("TWILIO_API_KEY_SID", "");
    vi.stubEnv("TWILIO_API_KEY_SECRET", "");
    vi.stubEnv("PUSH_DISPATCH_WEBHOOK_URL", "");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const { prisma, logCreate } = mockPrisma(calledEntry());

      await expect(dispatchCalledNotification(prisma, "qe_1", calledAt)).resolves.toEqual({
        channels: ["PUSH", "SMS"],
      });

      expect(fetchSpy).not.toHaveBeenCalled();
      const logged = logCreate.mock.calls.map(([arg]) => [arg.data.channel, arg.data.status, arg.data.errorMessage]);
      expect(logged).toEqual([["PUSH", "FAILED", "PUSH_PROVIDER_NOT_CONFIGURED"]]);
      expect(textLogged()).toEqual([["SMS", "FAILED", "SMS_PROVIDER_NOT_CONFIGURED"]]);
    } finally {
      fetchSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
