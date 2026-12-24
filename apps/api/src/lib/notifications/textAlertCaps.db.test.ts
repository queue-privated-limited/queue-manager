import { PrismaPg } from "@prisma/adapter-pg";
import * as Sentry from "@sentry/nextjs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
import { deleteAccountData } from "@/lib/account/deleteAccount";
import { getLocationQueueDate } from "@/lib/queue/date";
import { callNext, findEntryToMove, moveEntry } from "@/lib/queue/lifecycle";
import { dropAfterTasks, runAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { dispatchCalledNotification, dispatchTurnApproachingNotifications } from "./dispatcher";
import { resetSendCapStateForTests } from "./sendCaps";
import type { NotificationProviders } from "./providers";
import { reserveTextAlert } from "./textAlertGuard";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));

/**
 * QM-213 against a real Postgres: the SMS caps are counted from NotificationLog rows reserved
 * before the provider is called, so they hold under concurrency, across a restart and across an
 * account deletion; each alert goes out on one text channel only, to Indian mobiles only, and never
 * to a walk-in no desk code confirmed (QM-215). Runs only when TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm213${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const TZ = "Asia/Kolkata";
// Phones unique to this run, so rows another run left behind can't count against these.
const stem = `+917${String(Date.now() % 1e8).padStart(8, "0")}`;
const phone = (n: number) => `${stem}${n}`;

const SUPPRESSED = "NOTIFICATION_SUPPRESSED";
const COUNTED_STATUSES = ["PENDING", "SENT", "FAILED"] as const;

// Each test sends up to seven alerts one after another, each a locked transaction and an update, so
// on a loaded shared test database the default 5 seconds isn't enough.
describe.skipIf(!url)("durable SMS caps, one channel per alert, India-only destinations (QM-213)", { timeout: 30_000 }, () => {
  let db: PrismaClient;
  const queueDate = getLocationQueueDate(TZ);
  const tokens = new Map<string, number>();
  const extraClients: PrismaClient[] = [];

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-213 Clinic", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.user.create({
      data: { id: id("owner"), name: "Owner", email: `${id("owner")}@qm213.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
    });
    await db.serviceLocation.createMany({
      data: ["main", "undo", "moveend"].map((name) => ({
        id: id(name),
        organizationId: id("org"),
        name: `QM-213 ${name}`,
        timezone: TZ,
        notifyThreshold: 0,
      })),
    });
  });

  afterAll(async () => {
    if (!db) return;
    const entries = await db.queueEntry.findMany({ where: { locationId: { startsWith: run } }, select: { id: true } });
    const entryIds = entries.map((e) => e.id);
    await db.auditLog.deleteMany({
      where: { OR: [{ entityId: { in: entryIds } }, { entityId: { startsWith: run } }, { actorId: { startsWith: run } }] },
    });
    await db.notificationLog.deleteMany({ where: { queueEntryId: { in: entryIds } } });
    await db.queueEntry.deleteMany({ where: { locationId: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
    await Promise.all(extraClients.map((c) => c.$disconnect()));
  });

  let fetchMock: MockInstance<typeof fetch>;

  beforeEach(() => {
    dropAfterTasks();
    vi.mocked(Sentry.captureMessage).mockClear();
    resetSendCapStateForTests();
    // A Restricted API Key, never the account's Auth Token (QM-213).
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC213");
    vi.stubEnv("TWILIO_API_KEY_SID", "SK213");
    vi.stubEnv("TWILIO_API_KEY_SECRET", "key-secret");
    vi.stubEnv("TWILIO_SMS_FROM", "+15005550006");
    vi.stubEnv("TWILIO_WHATSAPP_FROM", "+15005550007");
    vi.stubEnv("TWILIO_WHATSAPP_CONTENT_SID_APPROACHING", "HXapproaching");
    vi.stubEnv("TWILIO_WHATSAPP_CONTENT_SID_NEXT", "HXnext");
    vi.stubEnv("TWILIO_WHATSAPP_CONTENT_SID_CALLED", "HXcalled");
    vi.stubEnv("PUSH_DISPATCH_WEBHOOK_URL", "https://push.example/send");
    fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(JSON.stringify({ sid: "SM213" }), { status: 201 }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const stubProviders = (): NotificationProviders => ({
    sendPush: vi.fn(async () => ({ ok: true, providerMessageId: "push" })),
    sendSms: vi.fn(async () => ({ ok: true, providerMessageId: "SM-stub" })),
    sendWhatsApp: vi.fn(async () => ({ ok: true, providerMessageId: "WA-stub" })),
  });

  /** An account whose phone is verified (QM-214: alerts go to it); an insert can't start verified. */
  const account = async (name: string, phoneNumber: string) => {
    await db.user.create({
      data: { id: id(name), name, email: `${id(name)}@qm213.example`, passwordHash: "x", role: "USER", phone: phoneNumber },
    });
    await db.user.update({ where: { id: id(name) }, data: { phoneVerifiedAt: new Date() } });
    return id(name);
  };

  const ticket = async (opts: {
    userId: string | null;
    phoneNumber: string;
    location?: string;
    status?: "WAITING" | "IN_PROGRESS";
    entryType?: "ONLINE" | "WALK_IN";
    client?: PrismaClient;
  }) => {
    const locationId = id(opts.location ?? "main");
    const tokenNumber = (tokens.get(locationId) ?? 0) + 1;
    tokens.set(locationId, tokenNumber);
    const status = opts.status ?? "IN_PROGRESS";
    const entry = await (opts.client ?? db).queueEntry.create({
      data: {
        locationId,
        userId: opts.userId,
        patientName: "Patient",
        phoneNumber: opts.phoneNumber,
        smsConsent: true,
        tokenNumber,
        queueDate,
        entryType: opts.entryType ?? "ONLINE",
        status,
        calledAt: status === "IN_PROGRESS" ? new Date() : null,
      },
      select: { id: true, calledAt: true },
    });
    return entry;
  };

  /** Sends "it's your turn" for a ticket created already called. */
  const call = async (entry: { id: string; calledAt: Date | null }, providers: NotificationProviders) =>
    dispatchCalledNotification(db, entry.id, entry.calledAt!, providers);

  /** Text-channel rows that count against a cap: reserved, sent, or failed after reaching the provider. */
  const textRows = (where: { queueEntryId?: { in: string[] } | string; kind?: "APPROACHING" | "CALLED" }) =>
    db.notificationLog.findMany({
      where: { ...where, channel: { in: ["SMS", "WHATSAPP"] }, status: { in: [...COUNTED_STATUSES] } },
    });

  const suppressions = async (entryIds: string[]) =>
    (
      await db.auditLog.findMany({
        where: { action: SUPPRESSED, entityType: "QueueEntry", entityId: { in: entryIds } },
        orderBy: { createdAt: "asc" },
      })
    ).map((row) => row.metadata as Record<string, unknown>);

  const twilioBodies = () =>
    fetchMock.mock.calls
      .filter(([u]) => new URL(String(u)).hostname === "api.twilio.com")
      .map(([, init]) => Object.fromEntries(new URLSearchParams(String((init as RequestInit).body))));

  it("reserves before sending: 20 concurrent alerts to one phone with a cap of 6 send exactly 6", async () => {
    vi.stubEnv("TEXT_ALERT_CAP_PHONE_DAY", "6");
    const p = phone(0);
    // Twenty accounts sharing one number, each with a ticket the desk has just called.
    const userIds = Array.from({ length: 20 }, (_, i) => id(`conc${i}`));
    await db.user.createMany({
      data: userIds.map((userId) => ({ id: userId, name: "Conc", email: `${userId}@qm213.example`, passwordHash: "x", role: "USER" as const, phone: p })),
    });
    await db.user.updateMany({ where: { id: { in: userIds } }, data: { phoneVerifiedAt: new Date() } });
    const calledAt = new Date();
    await db.serviceLocation.create({
      data: { id: id("conc"), organizationId: id("org"), name: "QM-213 conc", timezone: TZ, notifyThreshold: 0 },
    });
    await db.queueEntry.createMany({
      data: userIds.map((userId, i) => ({
        locationId: id("conc"),
        userId,
        patientName: "Patient",
        phoneNumber: p,
        smsConsent: true,
        tokenNumber: i + 1,
        queueDate,
        status: "IN_PROGRESS" as const,
        calledAt,
      })),
    });
    const entries = await db.queueEntry.findMany({ where: { locationId: id("conc") }, select: { id: true, calledAt: true } });
    expect(entries).toHaveLength(20);
    const providers = stubProviders();

    await Promise.all(entries.map((entry) => call(entry, providers)));

    expect(providers.sendSms).toHaveBeenCalledTimes(6);
    // One channel per alert: WhatsApp sends nothing until it is enabled.
    expect(providers.sendWhatsApp).not.toHaveBeenCalled();
    const ids = entries.map((e) => e.id);
    expect(await textRows({ queueEntryId: { in: ids } })).toHaveLength(6);
    const refused = await suppressions(ids);
    expect(refused).toEqual(Array.from({ length: 14 }, () => ({ channel: "SMS", kind: "CALLED", reason: "PHONE_CAP" })));
  });

  it("refuses the 7th send for one account, whatever number each ticket stored", async () => {
    // QM-214: every alert goes to the account's one verified phone, whatever number each ticket
    // stored, so the per-phone cap is raised here and only the per-account cap can stop the seventh.
    vi.stubEnv("TEXT_ALERT_CAP_PHONE_DAY", "100");
    const userId = await account("acct", phone(9));
    const providers = stubProviders();
    const sent = [];
    for (let i = 0; i < 7; i++) {
      const entry = await ticket({ userId, phoneNumber: `+918${String(Date.now() % 1e8).padStart(8, "0")}${i}` });
      await call(entry, providers);
      sent.push(entry.id);
    }

    expect(providers.sendSms).toHaveBeenCalledTimes(6);
    expect(await suppressions(sent)).toEqual([{ channel: "SMS", kind: "CALLED", reason: "ACCOUNT_CAP" }]);
  });

  it("refuses a send past the organization's daily cap", async () => {
    // A clinic of its own, so only its rows count; the cap is set to what this test sends.
    await db.organization.create({ data: { id: id("org2"), name: "QM-213 Clinic 2", slug: id("org2"), reviewStatus: "APPROVED" } });
    await db.serviceLocation.create({ data: { id: id("org2loc"), organizationId: id("org2"), name: "QM-213 org2", timezone: TZ } });
    vi.stubEnv("TEXT_ALERT_CAP_ORGANIZATION_DAY", "2");
    const providers = stubProviders();
    const entries = [];
    for (let i = 0; i < 3; i++) {
      const number = `+916${String(Date.now() % 1e8).padStart(8, "0")}${i}`;
      const entry = await ticket({ userId: await account(`org2u${i}`, number), phoneNumber: number, location: "org2loc" });
      await call(entry, providers);
      entries.push(entry.id);
    }

    expect(providers.sendSms).toHaveBeenCalledTimes(2);
    expect(await suppressions(entries)).toEqual([{ channel: "SMS", kind: "CALLED", reason: "ORGANIZATION_CAP" }]);
  });

  it("call, undo, call sends one CALLED SMS", async () => {
    const p = phone(1);
    const t = await ticket({ userId: await account("undo", p), phoneNumber: p, location: "undo", status: "WAITING" });
    const location = { id: id("undo"), timezone: TZ };

    expect((await callNext(db, location, id("owner"))).ok).toBe(true);
    await runAfterTasks();
    const undone = await moveEntry(db, (await findEntryToMove(db, t.id))!, location, { status: "WAITING" }, id("owner"));
    expect(undone.ok).toBe(true);
    await runAfterTasks();
    expect((await callNext(db, location, id("owner"))).ok).toBe(true);
    await runAfterTasks();

    expect(await textRows({ queueEntryId: t.id, kind: "CALLED" })).toHaveLength(1);
    expect(twilioBodies().filter((f) => f.Body?.includes("your turn now"))).toHaveLength(1);
    expect(await suppressions([t.id])).toContainEqual({ channel: "SMS", kind: "CALLED", reason: "TICKET_CAP" });
  });

  it("move to end, then reaching the threshold again, sends no second APPROACHING", async () => {
    const p = phone(2);
    const t = await ticket({ userId: await account("moveend", p), phoneNumber: p, location: "moveend", status: "WAITING" });
    const location = { id: id("moveend"), timezone: TZ };

    await dispatchTurnApproachingNotifications(db, id("moveend"), queueDate);
    const missed = await moveEntry(db, (await findEntryToMove(db, t.id))!, location, { status: "NO_SHOW" }, id("owner"));
    expect(missed.ok).toBe(true);
    await runAfterTasks();
    const back = await moveEntry(
      db,
      (await findEntryToMove(db, t.id))!,
      location,
      { status: "WAITING", placement: "end" },
      id("owner"),
    );
    expect(back.ok).toBe(true);
    await runAfterTasks();

    // The ticket was claimed and alerted again (push), but its SMS had already gone out once.
    expect((await db.queueEntry.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("NOTIFIED");
    expect(await textRows({ queueEntryId: t.id, kind: "APPROACHING" })).toHaveLength(1);
    expect(await suppressions([t.id])).toContainEqual({ channel: "SMS", kind: "APPROACHING", reason: "TICKET_CAP" });
  });

  it("refuses the 7th send to one phone across two accounts and a walk-in", async () => {
    const p = phone(3);
    const a = await account("twoA", p);
    const b = await account("twoB", p);
    const providers = stubProviders();
    for (let i = 0; i < 4; i++) await call(await ticket({ userId: a, phoneNumber: p }), providers);
    for (let i = 0; i < 2; i++) await call(await ticket({ userId: b, phoneNumber: p }), providers);
    expect(providers.sendSms).toHaveBeenCalledTimes(6);

    const walkIn = await ticket({ userId: null, phoneNumber: p, entryType: "WALK_IN" });
    await call(walkIn, providers);
    const seventh = await ticket({ userId: b, phoneNumber: p });
    await call(seventh, providers);

    expect(providers.sendSms).toHaveBeenCalledTimes(6);
    expect(await suppressions([walkIn.id])).toEqual([{ channel: "SMS", kind: "CALLED", reason: "WALK_IN" }]);
    expect(await suppressions([seventh.id])).toEqual([{ channel: "SMS", kind: "CALLED", reason: "PHONE_CAP" }]);
  });

  it("still refuses after the account is deleted and its holder rejoins", async () => {
    const p = phone(4);
    const gone = await account("deleted", p);
    const providers = stubProviders();
    for (let i = 0; i < 6; i++) await call(await ticket({ userId: gone, phoneNumber: p }), providers);
    await db.$transaction((tx) => deleteAccountData(tx, gone));

    const rejoined = await ticket({ userId: await account("rejoined", p), phoneNumber: p });
    await call(rejoined, providers);

    expect(providers.sendSms).toHaveBeenCalledTimes(6);
    expect(await suppressions([rejoined.id])).toEqual([{ channel: "SMS", kind: "CALLED", reason: "PHONE_CAP" }]);
  });

  it("still refuses after a restart: a new process on the same database", async () => {
    const p = phone(5);
    const before = await account("restartA", p);
    const providers = stubProviders();
    for (let i = 0; i < 6; i++) await call(await ticket({ userId: before, phoneNumber: p }), providers);

    vi.resetModules();
    const fresh = await import("./dispatcher");
    const db2 = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    extraClients.push(db2);
    const later = await ticket({ userId: await account("restartB", p), phoneNumber: p, client: db2 });
    await fresh.dispatchCalledNotification(db2, later.id, later.calledAt!, providers);

    expect(providers.sendSms).toHaveBeenCalledTimes(6);
    expect(await suppressions([later.id])).toEqual([{ channel: "SMS", kind: "CALLED", reason: "PHONE_CAP" }]);
  });

  it("the global budget fails closed and reports to Sentry with no personal data", async () => {
    vi.stubEnv("TEXT_ALERT_CAP_GLOBAL_DAY", "0");
    const p = phone(6);
    const entry = await ticket({ userId: await account("global", p), phoneNumber: p });
    const providers = stubProviders();

    await call(entry, providers);

    expect(providers.sendSms).not.toHaveBeenCalled();
    expect(await suppressions([entry.id])).toEqual([{ channel: "SMS", kind: "CALLED", reason: "GLOBAL_CAP" }]);
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    const reported = JSON.stringify(vi.mocked(Sentry.captureMessage).mock.calls);
    expect(reported).not.toContain(p.slice(3));
    expect(reported).not.toContain(id("global"));
  });

  it("a +1, +44 or Indian landline number makes no provider call", async () => {
    const providers = stubProviders();
    const foreign = [];
    for (const number of ["+12025550143", "+447700900143", "+911123456789"]) {
      const entry = await ticket({ userId: await account(`foreign${number.slice(1, 4)}`, number), phoneNumber: number });
      await call(entry, providers);
      foreign.push(entry.id);
    }

    expect(providers.sendSms).not.toHaveBeenCalled();
    expect(providers.sendWhatsApp).not.toHaveBeenCalled();
    expect(providers.sendPush).toHaveBeenCalledTimes(3);
    expect(await textRows({ queueEntryId: { in: foreign } })).toEqual([]);
    expect(await suppressions(foreign)).toEqual(
      foreign.map(() => ({ channel: "SMS", kind: "CALLED", reason: "DESTINATION_NOT_ALLOWED" })),
    );
  });

  it("the guard itself refuses a walk-in its caller doesn't say was confirmed (QM-215)", async () => {
    const entry = await ticket({ userId: null, phoneNumber: phone(7), entryType: "WALK_IN" });
    const request = {
      queueEntryId: entry.id,
      kind: "CALLED",
      channel: "SMS",
      phoneNumber: phone(7),
      userId: null,
      organizationId: id("org"),
      entryType: "WALK_IN",
    } as const;
    expect(await reserveTextAlert(db, { ...request, phoneConfirmed: false })).toEqual({ ok: false, reason: "WALK_IN" });
    expect(await reserveTextAlert(db, { ...request, phoneConfirmed: true })).toMatchObject({ ok: true });
  });

  // QM-227: alerts turned off between the dispatcher's read of the ticket and the reservation.
  describe("consent withdrawn while a text is being prepared", () => {
    const prepared = async (n: number, entryType: "ONLINE" | "WALK_IN") => {
      const phoneNumber = `+919${String((Date.now() % 1e7) * 100 + n).padStart(9, "0")}`;
      const userId = entryType === "ONLINE" ? await account(`withdrawn${n}`, phoneNumber) : null;
      const entry = await ticket({ userId, phoneNumber, entryType });
      const request = {
        queueEntryId: entry.id,
        kind: "CALLED",
        channel: "SMS",
        phoneNumber,
        userId,
        organizationId: id("org"),
        entryType,
        phoneConfirmed: entryType === "WALK_IN",
      } as const;
      return { entry, request };
    };
    const CONSENT_OFF = { ok: false, reason: "CONSENT_WITHDRAWN" };

    it.each(["WALK_IN", "ONLINE"] as const)("reserves nothing for the %s ticket", async (entryType) => {
      const { entry, request } = await prepared(entryType === "WALK_IN" ? 1 : 2, entryType);
      await db.queueEntry.update({ where: { id: entry.id }, data: { smsConsent: false } });
      expect(await reserveTextAlert(db, request)).toEqual(CONSENT_OFF);
      expect(await textRows({ queueEntryId: entry.id })).toEqual([]);
      expect(await suppressions([entry.id])).toEqual([{ channel: "SMS", kind: "CALLED", reason: "CONSENT_WITHDRAWN" }]);
    });

    it("waits for a withdrawal that is being saved, and then sees it", async () => {
      const { entry, request } = await prepared(3, "WALK_IN");
      let reserving: ReturnType<typeof reserveTextAlert> | undefined;
      await db.$transaction(async (tx) => {
        await tx.queueEntry.update({ where: { id: entry.id }, data: { smsConsent: false } });
        reserving = reserveTextAlert(db, request);
        // Long enough for a reservation that doesn't wait to be made.
        const first = await Promise.race([reserving, new Promise((resolve) => setTimeout(() => resolve("waiting"), 500))]);
        expect(first).toBe("waiting");
      });
      expect(await reserving).toEqual(CONSENT_OFF);
      expect(await textRows({ queueEntryId: entry.id })).toEqual([]);
    });
  });

  it("a walk-in with consent and no confirmed code gets no SMS or WhatsApp", async () => {
    const p = phone(7);
    const providers = stubProviders();
    const entry = await ticket({ userId: null, phoneNumber: p, entryType: "WALK_IN" });

    await call(entry, providers);

    expect(providers.sendSms).not.toHaveBeenCalled();
    expect(providers.sendWhatsApp).not.toHaveBeenCalled();
    expect(await textRows({ queueEntryId: entry.id })).toEqual([]);
    expect(await suppressions([entry.id])).toEqual([{ channel: "SMS", kind: "CALLED", reason: "WALK_IN" }]);
  });

  it("deleteAccountData and the 48-hour sweep leave no personal data behind", async () => {
    const p = phone(8);
    const userId = await account("erased", p);
    const entry = await ticket({ userId, phoneNumber: p });
    await call(entry, stubProviders());
    // Stands for a row a suite running beside this one has just written (QM-229).
    const beside = await ticket({ userId: await account("beside", p), phoneNumber: p });
    await call(beside, stubProviders());
    const hashOf = async (queueEntryId = entry.id) =>
      (
        await db.$queryRaw<Array<{ recipientHash: string | null }>>`
          SELECT "recipientHash" FROM "NotificationLog" WHERE "queueEntryId" = ${queueEntryId} AND channel = 'SMS'`
      ).map((r) => r.recipientHash);
    const [hash] = await hashOf();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);

    await db.$transaction((tx) => deleteAccountData(tx, userId));
    const { sweepRecipientHashes } = await import("./textAlertGuard");
    // Only this row is made older: the sweep covers the whole table, so on a future clock it would
    // clear the hashes of suites running beside this one (QM-229).
    const age = (ms: number) =>
      db.notificationLog.updateMany({ where: { queueEntryId: entry.id, channel: "SMS" }, data: { createdAt: new Date(Date.now() - ms) } });

    // Kept up to 48 hours for the caps, an accepted residual risk (QM-72)...
    await age(47 * 3600_000);
    await sweepRecipientHashes(db);
    expect((await hashOf())[0]).not.toBeNull();
    // ...and gone after.
    await age(48 * 3600_000 + 60_000);
    await sweepRecipientHashes(db);
    expect(await hashOf()).toEqual([null]);
    expect(await hashOf(beside.id)).toEqual([hash]);

    const left = JSON.stringify([
      await db.queueEntry.findUniqueOrThrow({ where: { id: entry.id } }),
      await db.notificationLog.findMany({ where: { queueEntryId: entry.id } }),
      await db.auditLog.findMany({ where: { entityId: entry.id } }),
    ]);
    expect(left).not.toContain(p.slice(3));
  });
});
