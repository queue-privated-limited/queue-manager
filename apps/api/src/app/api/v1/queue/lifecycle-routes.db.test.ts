import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type QueueStatus } from "../../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { getLocationQueueDate } from "@/lib/queue/date";
import { publishQueueUpdate } from "@/lib/queue/events";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { dropAfterTasks, pendingAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { PATCH as statusPatch } from "./[id]/status/route";
import { POST as cancelPost } from "./[id]/cancel/route";
import { POST as callNextPost } from "./call-next/route";
import { POST as closeDayPost } from "./close-day/route";
import { POST as joinPost } from "./join/route";
import { POST as walkInPost } from "./walk-in/route";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));

/**
 * QM-188: pins what the queue routes answer, write and announce, against a real Postgres, so the
 * move of their lifecycle into one module can't change it: status codes, error codes, response
 * shapes, audit actions and metadata, and the after-commit live update and alerts.
 * Runs only when TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm188r${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const TZ = "Asia/Kolkata";

const DESK_ENTRY_KEYS = [
  "age",
  "completedAt",
  "createdAt",
  "entryType",
  "gender",
  "id",
  "locationId",
  "locationName",
  "notes",
  "notifiedAt",
  "patientName",
  "positionAhead",
  "queueDate",
  "status",
  "tokenNumber",
];

describe.skipIf(!url)("queue routes against a real Postgres (QM-188 characterisation)", () => {
  let db: PrismaClient;
  let token = 0;
  const today = () => getLocationQueueDate(TZ);

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-188 Clinic", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.user.createMany({
      data: [
        { id: id("owner"), name: "Owner", email: `${id("owner")}@qm188.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
        { id: id("rohit"), name: "Rohit", email: `${id("rohit")}@qm188.example`, passwordHash: "x", role: "USER", phone: "+919811111111" },
        { id: id("meera"), name: "Meera", email: `${id("meera")}@qm188.example`, passwordHash: "x", role: "USER", phone: "+919822222222" },
      ],
    });
    await db.serviceLocation.createMany({
      data: ["desk", "call", "empty", "close"].map((name) => ({
        id: id(name),
        organizationId: id("org"),
        name: `QM-188 ${name}`,
        timezone: TZ,
        notifyThreshold: 0,
      })),
    });
  });

  afterAll(async () => {
    if (!db) return;
    await db.auditLog.deleteMany({ where: { OR: [{ entityId: { startsWith: run } }, { actorId: { startsWith: run } }] } });
    await db.notificationLog.deleteMany({ where: { queueEntryId: { startsWith: run } } });
    await db.queueEntry.deleteMany({ where: { locationId: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(publishQueueUpdate).mockClear();
    resetRateLimiterForTests();
    dropAfterTasks();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
  });

  const bearer = async (sub: string, role: "SERVICE_PROVIDER" | "USER") => {
    const { token: jwt } = await signAccessToken({
      sub: id(sub),
      email: `${sub}@qm188.example`,
      role,
      ...(role === "SERVICE_PROVIDER" ? { organizationId: id("org") } : {}),
    });
    return `Bearer ${jwt}`;
  };
  const request = async (path: string, body: unknown, as: [string, "SERVICE_PROVIDER" | "USER"] = ["owner", "SERVICE_PROVIDER"], method = "POST") =>
    new Request(`http://localhost/api/v1/queue/${path}`, {
      method,
      headers: { "Content-Type": "application/json", Authorization: await bearer(...as) },
      body: JSON.stringify(body),
    });
  const addEntry = async (
    name: string,
    data: Partial<{
      status: QueueStatus;
      userId: string | null;
      queueDate: Date;
      notifiedAt: Date | null;
      completedAt: Date | null;
      anonymizedAt: Date | null;
      location: string;
    }> = {},
  ) => {
    const { location = "desk", ...rest } = data;
    token += 1;
    return db.queueEntry.create({
      data: {
        id: id(name),
        locationId: id(location),
        patientName: `Patient ${name}`,
        phoneNumber: "+919800000000",
        smsConsent: false,
        tokenNumber: token,
        queueDate: today(),
        ...rest,
      },
    });
  };
  const setStatus = async (name: string, body: Record<string, unknown>) =>
    statusPatch(await request(`${id(name)}/status`, body, ["owner", "SERVICE_PROVIDER"], "PATCH"), {
      params: Promise.resolve({ id: id(name) }),
    });
  const lastAudit = (entityId: string) =>
    db.auditLog.findFirst({ where: { entityId }, orderBy: { createdAt: "desc" } });
  const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

  describe("PATCH /queue/:id/status", () => {
    it("completes a visit with notes: 200, the desk entry shape, an audit row, a live update and alerts", async () => {
      await addEntry("complete", { status: "IN_PROGRESS" });
      const res = await setStatus("complete", { status: "COMPLETED", notes: "Rx issued" });
      expect(res.status).toBe(200);
      const { entry } = (await res.json()) as { entry: Record<string, unknown> };
      expect(Object.keys(entry).sort()).toEqual(DESK_ENTRY_KEYS);
      expect(entry).toMatchObject({
        id: id("complete"),
        locationName: "QM-188 desk",
        status: "COMPLETED",
        notes: "Rx issued",
        positionAhead: 0,
        queueDate: today().toISOString().slice(0, 10),
      });
      expect(entry.completedAt).toEqual(expect.any(String));
      expect(await lastAudit(id("complete"))).toMatchObject({
        actorId: id("owner"),
        action: "QUEUE_STATUS_UPDATED",
        metadata: { locationId: id("desk"), from: "IN_PROGRESS", to: "COMPLETED" },
      });
      expect(publishQueueUpdate).toHaveBeenCalledWith(id("desk"), "status");
      expect(pendingAfterTasks()).toBe(1); // turn-approaching only: not a call
    });

    it("ignores notes on a move that isn't Complete", async () => {
      await addEntry("noshow", { status: "IN_PROGRESS" });
      const res = await setStatus("noshow", { status: "NO_SHOW", notes: "ignored" });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { entry: { notes: string | null } }).entry.notes).toBeNull();
    });

    it("Start on a waiting ticket is a call: stamps calledAt and queues the your-turn alert too", async () => {
      await addEntry("start");
      const res = await setStatus("start", { status: "IN_PROGRESS" });
      expect(res.status).toBe(200);
      expect((await db.queueEntry.findUniqueOrThrow({ where: { id: id("start") } })).calledAt).toBeInstanceOf(Date);
      expect(pendingAfterTasks()).toBe(2);
    });

    it("answers 404 ENTRY_NOT_FOUND for an unknown entry", async () => {
      const res = await setStatus("missing", { status: "IN_PROGRESS" });
      expect(res.status).toBe(404);
      expect(await errorCode(res)).toBe("ENTRY_NOT_FOUND");
    });

    it("refuses a move the desk can't make with 409 INVALID_TRANSITION and writes nothing", async () => {
      await addEntry("invalid");
      const res = await setStatus("invalid", { status: "COMPLETED" });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: { code: "INVALID_TRANSITION", message: "Cannot transition queue entry from WAITING to COMPLETED" },
      });
      expect(await lastAudit(id("invalid"))).toBeNull();
      expect(publishQueueUpdate).not.toHaveBeenCalled();
    });

    it("refuses a stale undo with 409 STATUS_CHANGED", async () => {
      await addEntry("stale", { status: "COMPLETED", completedAt: new Date() });
      const res = await setStatus("stale", { status: "IN_PROGRESS", expectedStatus: "IN_PROGRESS" });
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("STATUS_CHANGED");
    });

    it("reopens a just-completed visit: clears completedAt, audited as a reversal, not a call", async () => {
      await addEntry("reopen", { status: "COMPLETED", completedAt: new Date() });
      const res = await setStatus("reopen", { status: "IN_PROGRESS" });
      expect(res.status).toBe(200);
      const row = await db.queueEntry.findUniqueOrThrow({ where: { id: id("reopen") } });
      expect(row).toMatchObject({ status: "IN_PROGRESS", completedAt: null, calledAt: null });
      expect((await lastAudit(id("reopen")))?.action).toBe("QUEUE_STATUS_REVERSED");
      expect(pendingAfterTasks()).toBe(1);
    });

    it("refuses to reopen a visit completed too long ago with 409 UNDO_WINDOW_PASSED", async () => {
      await addEntry("old-complete", { status: "COMPLETED", completedAt: new Date(Date.now() - 11 * 60_000) });
      const res = await setStatus("old-complete", { status: "IN_PROGRESS" });
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("UNDO_WINDOW_PASSED");
    });

    it("refuses to change back an earlier day's entry with 409 NOT_TODAY", async () => {
      const yesterday = new Date(today().getTime() - 86_400_000);
      await addEntry("yesterday", { status: "NO_SHOW", queueDate: yesterday });
      const res = await setStatus("yesterday", { status: "WAITING" });
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("NOT_TODAY");
    });

    it("brings an alerted no-show back as NOTIFIED in their original place", async () => {
      const entry = await addEntry("back", { status: "NO_SHOW", notifiedAt: new Date() });
      const res = await setStatus("back", { status: "WAITING" });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { entry: { status: string; tokenNumber: number } };
      expect(body.entry).toMatchObject({ status: "NOTIFIED", tokenNumber: entry.tokenNumber });
      expect((await lastAudit(id("back")))?.action).toBe("QUEUE_STATUS_REVERSED");
    });

    it("refuses the original place after the bring-back window with 409 BRING_BACK_WINDOW_PASSED", async () => {
      await addEntry("late", { status: "NO_SHOW" });
      await db.$executeRaw`UPDATE "QueueEntry" SET "updatedAt" = ${new Date(Date.now() - 31 * 60_000)} WHERE id = ${id("late")}`;
      const res = await setStatus("late", { status: "WAITING" });
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("BRING_BACK_WINDOW_PASSED");
    });

    it("sends a late no-show to the end of the line with a new token and clears their alert", async () => {
      const entry = await addEntry("end", { status: "NO_SHOW", notifiedAt: new Date() });
      await db.$executeRaw`UPDATE "QueueEntry" SET "updatedAt" = ${new Date(Date.now() - 31 * 60_000)} WHERE id = ${id("end")}`;
      const max = await db.queueEntry.aggregate({ where: { locationId: id("desk"), queueDate: today() }, _max: { tokenNumber: true } });
      const res = await setStatus("end", { status: "WAITING", placement: "end" });
      expect(res.status).toBe(200);
      const row = await db.queueEntry.findUniqueOrThrow({ where: { id: id("end") } });
      expect(row).toMatchObject({ status: "WAITING", notifiedAt: null, tokenNumber: (max._max.tokenNumber ?? 0) + 1 });
      token = row.tokenNumber;
      expect(await lastAudit(id("end"))).toMatchObject({
        action: "QUEUE_STATUS_REVERSED",
        metadata: {
          locationId: id("desk"),
          from: "NO_SHOW",
          to: "WAITING",
          placement: "end",
          fromTokenNumber: entry.tokenNumber,
          tokenNumber: row.tokenNumber,
        },
      });
    });

    it("refuses end-of-line placement for any other move with 409 INVALID_TRANSITION", async () => {
      await addEntry("end-wrong", { status: "IN_PROGRESS" });
      const res = await setStatus("end-wrong", { status: "WAITING", placement: "end" });
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("INVALID_TRANSITION");
    });

    it("removes an entry made by mistake, keeping the reason in the audit row", async () => {
      await addEntry("remove");
      const res = await setStatus("remove", { status: "CANCELLED", reason: "Duplicate" });
      expect(res.status).toBe(200);
      expect(await lastAudit(id("remove"))).toMatchObject({
        action: "QUEUE_ENTRY_REMOVED_BY_STAFF",
        metadata: { from: "WAITING", to: "CANCELLED", reason: "Duplicate" },
      });
    });

    it("won't bring back a visitor who has another active ticket here today: 409 ALREADY_IN_QUEUE", async () => {
      await addEntry("rejoin-old", { status: "NO_SHOW", userId: id("meera") });
      await addEntry("rejoin-new", { userId: id("meera") });
      const res = await setStatus("rejoin-old", { status: "WAITING" });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: { code: "ALREADY_IN_QUEUE", message: "This visitor already has another active ticket here today" },
      });
      expect((await db.queueEntry.findUniqueOrThrow({ where: { id: id("rejoin-old") } })).status).toBe("NO_SHOW");
      await db.queueEntry.update({ where: { id: id("rejoin-new") }, data: { status: "CANCELLED" } });
    });

    it("won't reopen a deleted visitor's anonymized entry: 409 INVALID_TRANSITION", async () => {
      await addEntry("anon", { status: "NO_SHOW", anonymizedAt: new Date() });
      const res = await setStatus("anon", { status: "WAITING" });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: { code: "INVALID_TRANSITION", message: "This visitor's account was deleted; their entry can't be reopened" },
      });
    });
  });

  describe("POST /queue/call-next", () => {
    it("calls the lowest waiting token: 200, the desk entry shape, an audit row, the live update and both alerts", async () => {
      await addEntry("call-2", { location: "call" });
      await addEntry("call-1", { location: "call", status: "NOTIFIED", notifiedAt: new Date() });
      // call-2 was added first, so it has the lower token.
      const res = await callNextPost(await request("call-next", { locationId: id("call") }));
      expect(res.status).toBe(200);
      const { entry } = (await res.json()) as { entry: Record<string, unknown> };
      expect(Object.keys(entry).sort()).toEqual(DESK_ENTRY_KEYS);
      expect(entry).toMatchObject({ id: id("call-2"), status: "IN_PROGRESS", locationName: "QM-188 call", positionAhead: 0 });
      expect(await lastAudit(id("call-2"))).toMatchObject({
        actorId: id("owner"),
        action: "QUEUE_CALLED_NEXT",
        metadata: { locationId: id("call"), from: "WAITING", to: "IN_PROGRESS" },
      });
      expect(publishQueueUpdate).toHaveBeenCalledWith(id("call"), "call_next");
      expect(pendingAfterTasks()).toBe(2);
    });

    it("answers 404 NO_WAITING_ENTRIES when nobody is waiting", async () => {
      const res = await callNextPost(await request("call-next", { locationId: id("empty") }));
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: { code: "NO_WAITING_ENTRIES", message: "No waiting tokens in queue" } });
      expect(publishQueueUpdate).not.toHaveBeenCalled();
    });
  });

  describe("POST /queue/:id/cancel", () => {
    const cancel = async (name: string, as: string) =>
      cancelPost(await request(`${id(name)}/cancel`, {}, [as, "USER"]), { params: Promise.resolve({ id: id(name) }) });

    it("answers another visitor's entry like an unknown one, cancels the holder's own, then refuses a second cancel", async () => {
      await addEntry("mine", { userId: id("rohit") });
      const other = await cancel("mine", "meera");
      expect(other.status).toBe(404);
      expect(await errorCode(other)).toBe("ENTRY_NOT_FOUND");

      const res = await cancel("mine", "rohit");
      expect(res.status).toBe(200);
      const { entry } = (await res.json()) as { entry: Record<string, unknown> };
      expect(Object.keys(entry).sort()).toEqual(
        ["createdAt", "entryType", "id", "locationId", "locationName", "patientName", "positionAhead", "queueDate", "status", "tokenNumber"],
      );
      expect(entry).toMatchObject({ status: "CANCELLED", locationName: "QM-188 desk", positionAhead: 0 });
      expect(await lastAudit(id("mine"))).toMatchObject({ actorId: id("rohit"), action: "QUEUE_ENTRY_CANCELLED" });
      expect(publishQueueUpdate).toHaveBeenCalledWith(id("desk"), "cancelled");
      expect(pendingAfterTasks()).toBe(1);

      const again = await cancel("mine", "rohit");
      expect(again.status).toBe(409);
      expect(await again.json()).toEqual({
        error: { code: "INVALID_TRANSITION", message: "Cannot cancel queue entry in status CANCELLED" },
      });
    });
  });

  describe("POST /queue/join, /queue/walk-in and /queue/close-day", () => {
    it("joins and takes a walk-in with the next tokens, then Close day expires the waiting ones and refuses new joins", async () => {
      const join = await joinPost(
        await request("join", { locationId: id("close"), smsConsent: false, idempotencyKey: `${run}-join-1` }, ["rohit", "USER"]),
      );
      expect(join.status).toBe(201);
      expect(((await join.json()) as { entry: { tokenNumber: number } }).entry.tokenNumber).toBe(1);
      expect(publishQueueUpdate).toHaveBeenCalledWith(id("close"), "joined");

      const walkIn = await walkInPost(
        await request("walk-in", { locationId: id("close"), patientName: "Asha", smsConsent: false, idempotencyKey: `${run}-walk-1` }),
      );
      expect(walkIn.status).toBe(201);
      const walkInEntry = ((await walkIn.json()) as { entry: { id: string; tokenNumber: number; positionAhead: number } }).entry;
      expect(walkInEntry).toMatchObject({ tokenNumber: 2, positionAhead: 1 });
      expect(publishQueueUpdate).toHaveBeenCalledWith(id("close"), "walkin");
      expect((await lastAudit(walkInEntry.id))?.action).toBe("WALKIN_CREATED");
      expect(pendingAfterTasks()).toBe(2);

      vi.mocked(publishQueueUpdate).mockClear();
      const close = await closeDayPost(await request("close-day", { locationId: id("close") }));
      expect(close.status).toBe(200);
      const closed = (await close.json()) as { location: { id: string; closedForToday: boolean }; expired: number };
      expect(closed).toMatchObject({ location: { id: id("close"), closedForToday: true }, expired: 2 });
      expect(await lastAudit(id("close"))).toMatchObject({
        actorId: id("owner"),
        action: "QUEUE_DAY_CLOSED",
        metadata: { expired: 2, queueDate: today().toISOString().slice(0, 10) },
      });
      expect(publishQueueUpdate).toHaveBeenCalledWith(id("close"), "status");

      const late = await joinPost(
        await request("join", { locationId: id("close"), smsConsent: false, idempotencyKey: `${run}-join-2` }, ["meera", "USER"]),
      );
      expect(late.status).toBe(409);
      expect(await late.json()).toEqual({ error: { code: "QUEUE_CLOSED", message: "Queue is closed for today at this location" } });
    });
  });
});
