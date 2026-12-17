import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type QueueStatus } from "../../../generated/prisma/client";
import { dispatchCalledNotification, dispatchTurnApproachingNotifications } from "@/lib/notifications/dispatcher";
import { dropAfterTasks, pendingAfterTasks, runAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { getLocationQueueDate } from "./date";
import { publishQueueUpdate } from "./events";
import { admitEntry, callNext, cancelOwnEntry, closeDay, findEntryToMove, moveEntry, type EntryMove } from "./lifecycle";

vi.mock("./events", () => ({ publishQueueUpdate: vi.fn() }));
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchTurnApproachingNotifications: vi.fn(async () => undefined),
  dispatchCalledNotification: vi.fn(async () => ({ channels: [] })),
}));

/**
 * QM-188: the queue-entry lifecycle module against a real Postgres: each verb's writes, audit rows
 * and after-commit events, its refusals, and what happens when desks race (concurrent call-next,
 * concurrent moves of one entry, a no-show sent to the end of the line while a visitor joins, and
 * Close day while a visitor joins). Runs only when TEST_DATABASE_URL names a migrated test
 * database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm188m${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const TZ = "Asia/Kolkata";

describe.skipIf(!url)("queue-entry lifecycle (QM-188)", () => {
  let db: PrismaClient;
  const tokens = new Map<string, number>();
  const today = () => getLocationQueueDate(TZ);
  const yesterday = () => new Date(today().getTime() - 86_400_000);

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-188 Clinic", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.user.createMany({
      data: ["owner", "rohit", "meera", "asha", "kiran", "dev"].map((name) => ({
        id: id(name),
        name,
        email: `${id(name)}@qm188.example`,
        passwordHash: "x",
        role: name === "owner" ? ("SERVICE_PROVIDER" as const) : ("USER" as const),
      })),
    });
  });

  afterAll(async () => {
    if (!db) return;
    await db.auditLog.deleteMany({ where: { OR: [{ entityId: { startsWith: run } }, { actorId: { startsWith: run } }] } });
    await db.queueEntry.deleteMany({ where: { locationId: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    dropAfterTasks();
  });

  const newLocation = async (name: string) => {
    const location = await db.serviceLocation.create({
      data: { id: id(name), organizationId: id("org"), name: `QM-188 ${name}`, timezone: TZ, notifyThreshold: 0 },
    });
    return location;
  };
  const addEntry = async (
    location: string,
    name: string,
    data: Partial<{
      status: QueueStatus;
      userId: string | null;
      queueDate: Date;
      notifiedAt: Date | null;
      completedAt: Date | null;
      calledAt: Date | null;
      anonymizedAt: Date | null;
    }> = {},
  ) => {
    const tokenNumber = (tokens.get(location) ?? 0) + 1;
    tokens.set(location, tokenNumber);
    return db.queueEntry.create({
      data: {
        id: id(name),
        locationId: id(location),
        patientName: `Patient ${name}`,
        phoneNumber: "",
        smsConsent: false,
        tokenNumber,
        queueDate: today(),
        ...data,
      },
    });
  };
  const row = (name: string) => db.queueEntry.findUniqueOrThrow({ where: { id: id(name) } });
  const audits = (entityId: string) => db.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: "asc" } });
  const move = async (name: string, m: EntryMove) => {
    const existing = await findEntryToMove(db, id(name));
    return moveEntry(db, existing!, { timezone: TZ }, m, id("owner"));
  };
  /** The client, with `hook` run right after the named queueEntry read (inside or outside a transaction). */
  const racing = (where: "root" | "tx", method: "findFirst" | "findUnique", hook: () => Promise<unknown>): PrismaClient => {
    const wrapDelegate = (target: object) =>
      new Proxy(target, {
        get(delegate, key) {
          const value = Reflect.get(delegate, key) as unknown;
          if (key !== method || typeof value !== "function") return typeof value === "function" ? value.bind(delegate) : value;
          return async (...args: unknown[]) => {
            const found = (await value.apply(delegate, args)) as unknown;
            await hook();
            return found;
          };
        },
      });
    // Hook the reads of `client` itself, or of the transaction clients its $transaction hands out.
    const wrapClient = <T extends object>(client: T, hookHere: boolean): T =>
      new Proxy(client, {
        get(target, key) {
          const value = Reflect.get(target, key) as unknown;
          if (key === "queueEntry" && hookHere) return wrapDelegate(value as object);
          if (key === "$transaction" && !hookHere) {
            return (fn: (tx: object) => Promise<unknown>) =>
              (target as unknown as PrismaClient).$transaction((tx) => fn(wrapClient(tx, true)));
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    return wrapClient(db, where === "root");
  };

  describe("admitEntry (join or walk-in)", () => {
    it("issues the next token, audits it, and announces a join or a walk-in once; a replay announces nothing", async () => {
      await newLocation("admit");
      const join = {
        locationId: id("admit"),
        userId: id("rohit"),
        patientName: "Rohit",
        phoneNumber: "+919811111111",
        smsConsent: true,
        entryType: "ONLINE" as const,
        idempotencyKey: `join:${id("rohit")}:k1`,
        actorId: id("rohit"),
        visitorJoin: true,
      };
      const joined = await admitEntry(db, join);
      expect(joined).toMatchObject({ ok: true, replayed: false, entry: { tokenNumber: 1, status: "WAITING" }, positionAhead: 0 });
      expect(publishQueueUpdate).toHaveBeenCalledWith(id("admit"), "joined");
      expect(pendingAfterTasks()).toBe(1);

      const walkIn = await admitEntry(db, {
        locationId: id("admit"),
        patientName: "Asha",
        phoneNumber: "",
        smsConsent: false,
        entryType: "WALK_IN",
        actorId: id("owner"),
      });
      expect(walkIn).toMatchObject({ ok: true, replayed: false, entry: { tokenNumber: 2 }, positionAhead: 1 });
      expect(publishQueueUpdate).toHaveBeenLastCalledWith(id("admit"), "walkin");
      if (!walkIn.ok) throw new Error("walk-in refused");
      expect((await audits(walkIn.entry.id)).map((a) => a.action)).toEqual(["WALKIN_CREATED"]);

      vi.clearAllMocks();
      dropAfterTasks();
      expect(await admitEntry(db, join)).toMatchObject({ ok: true, replayed: true, entry: { tokenNumber: 1 } });
      const refused = await admitEntry(db, { ...join, idempotencyKey: `join:${id("rohit")}:k2` });
      expect(refused).toMatchObject({ ok: false, status: 409, code: "ALREADY_IN_QUEUE" });
      expect(publishQueueUpdate).not.toHaveBeenCalled();
      expect(pendingAfterTasks()).toBe(0);
    });

    it("walk-ins: replays a retried key, refuses it for another patient, and flags a phone already in line unless told to issue anyway", async () => {
      await newLocation("walk");
      const walkIn = (patientName: string, phoneNumber: string, key: string | null, checkDuplicatePhone = true) =>
        admitEntry(db, {
          locationId: id("walk"),
          patientName,
          phoneNumber,
          smsConsent: false,
          entryType: "WALK_IN",
          actorId: id("owner"),
          idempotencyKey: key ? `walkin:${id("owner")}:${key}` : null,
          checkDuplicatePhone,
        });

      const first = await walkIn("Asha", "+919855555555", "w1");
      expect(first).toMatchObject({ ok: true, replayed: false, entry: { tokenNumber: 1 } });
      if (!first.ok) throw new Error("walk-in refused");

      // A retried submission gets the same token and writes nothing new.
      expect(await walkIn("Asha", "+919855555555", "w1")).toMatchObject({ ok: true, replayed: true, entry: { id: first.entry.id } });
      // The same key for a different patient is a different request.
      expect(await walkIn("Ravi", "+919855555555", "w1")).toEqual({
        ok: false,
        status: 409,
        code: "IDEMPOTENCY_KEY_CONFLICT",
        message: "Idempotency key already used for a different request",
      });
      // A phone that already holds a token today is flagged, with that token.
      expect(await walkIn("Ravi", "+919855555555", "w2")).toEqual({
        ok: false,
        status: 409,
        code: "DUPLICATE_PHONE",
        message: "Token 1 already has this phone number today",
        details: { tokenNumber: 1 },
      });
      // ...unless the desk issues anyway.
      expect(await walkIn("Ravi", "+919855555555", "w3", false)).toMatchObject({ ok: true, entry: { tokenNumber: 2 } });
      // Two walk-ins without a phone are never the same phone.
      expect(await walkIn("Kiran", "", "w4")).toMatchObject({ ok: true, entry: { tokenNumber: 3 } });
      expect(await walkIn("Meena", "", "w5")).toMatchObject({ ok: true, entry: { tokenNumber: 4 } });
      expect(await db.queueEntry.count({ where: { locationId: id("walk") } })).toBe(4);
    });
  });

  describe("callNext", () => {
    it("expires earlier days, calls the lowest waiting token, audits it and alerts after the response", async () => {
      await newLocation("call");
      await addEntry("call", "stale", { queueDate: yesterday() });
      await addEntry("call", "first", { status: "NOTIFIED", notifiedAt: new Date() });
      await addEntry("call", "second");

      const called = await callNext(db, { id: id("call"), timezone: TZ }, id("owner"));
      expect(called).toMatchObject({ ok: true, entry: { id: id("first"), status: "IN_PROGRESS" } });
      expect((await row("stale")).status).toBe("EXPIRED");
      const first = await row("first");
      expect(first.calledAt).toBeInstanceOf(Date);
      // ADR-006: the database trigger, not this module, starts the visit.
      expect(first.visitStartedAt).toBeInstanceOf(Date);
      expect(await audits(id("first"))).toEqual([
        expect.objectContaining({
          actorId: id("owner"),
          action: "QUEUE_CALLED_NEXT",
          metadata: { locationId: id("call"), from: "NOTIFIED", to: "IN_PROGRESS" },
        }),
      ]);
      expect(publishQueueUpdate).toHaveBeenCalledWith(id("call"), "call_next");

      // The alerts wait for the response, then go out: turn-approaching for the line, and one
      // "it's your turn" for this call, keyed on its calledAt.
      expect(pendingAfterTasks()).toBe(2);
      expect(dispatchCalledNotification).not.toHaveBeenCalled();
      await runAfterTasks();
      expect(dispatchTurnApproachingNotifications).toHaveBeenCalledWith(db, id("call"), first.queueDate);
      expect(dispatchCalledNotification).toHaveBeenCalledWith(db, id("first"), first.calledAt);
    });

    it("stays successful when sending the alerts fails afterwards", async () => {
      await newLocation("call-fail");
      await addEntry("call-fail", "only");
      vi.mocked(dispatchCalledNotification).mockRejectedValueOnce(new Error("provider down"));
      vi.mocked(dispatchTurnApproachingNotifications).mockRejectedValueOnce(new Error("provider down"));
      expect(await callNext(db, { id: id("call-fail"), timezone: TZ }, id("owner"))).toMatchObject({ ok: true });
      await expect(runAfterTasks()).resolves.toBeUndefined();
    });

    it("refuses with NO_WAITING_ENTRIES when nobody is waiting, announcing nothing", async () => {
      await newLocation("call-empty");
      await addEntry("call-empty", "busy", { status: "IN_PROGRESS" });
      expect(await callNext(db, { id: id("call-empty"), timezone: TZ }, id("owner"))).toEqual({
        ok: false,
        status: 404,
        code: "NO_WAITING_ENTRIES",
        message: "No waiting tokens in queue",
      });
      expect(publishQueueUpdate).not.toHaveBeenCalled();
      expect(pendingAfterTasks()).toBe(0);
    });

    it("refuses with INVALID_TRANSITION when the ticket it found was started at another desk first", async () => {
      await newLocation("call-race");
      await addEntry("call-race", "call-raced");
      const desk = racing("tx", "findFirst", () =>
        db.queueEntry.update({ where: { id: id("call-raced") }, data: { status: "IN_PROGRESS" } }),
      );
      expect(await callNext(desk, { id: id("call-race"), timezone: TZ }, id("owner"))).toEqual({
        ok: false,
        status: 409,
        code: "INVALID_TRANSITION",
        message: "Next token was claimed concurrently",
      });
      expect(await audits(id("call-raced"))).toEqual([]);
      expect(pendingAfterTasks()).toBe(0);
    });

    it("gives each concurrent call a different ticket, and the rest NO_WAITING_ENTRIES", async () => {
      await newLocation("call-many");
      for (const name of ["m1", "m2", "m3"]) await addEntry("call-many", name);
      const results = await Promise.all(
        Array.from({ length: 6 }, () => callNext(db, { id: id("call-many"), timezone: TZ }, id("owner"))),
      );
      const ids = results.flatMap((r) => (r.ok ? [r.entry.id] : []));
      expect(ids.sort()).toEqual([id("m1"), id("m2"), id("m3")]);
      expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.code)).toEqual(Array(3).fill("NO_WAITING_ENTRIES"));
      const calledAudits = await db.auditLog.count({ where: { action: "QUEUE_CALLED_NEXT", entityId: { in: ids } } });
      expect(calledAudits).toBe(3);
    });
  });

  describe("moveEntry", () => {
    beforeAll(async () => {
      await newLocation("desk");
    });

    it("completes a visit with notes and audits it", async () => {
      await addEntry("desk", "complete", { status: "IN_PROGRESS" });
      const moved = await move("complete", { status: "COMPLETED", notes: "Rx issued" });
      expect(moved).toMatchObject({ ok: true, entry: { status: "COMPLETED", notes: "Rx issued" } });
      expect((await row("complete")).completedAt).toBeInstanceOf(Date);
      expect((await audits(id("complete")))[0]).toMatchObject({
        action: "QUEUE_STATUS_UPDATED",
        metadata: { locationId: id("desk"), from: "IN_PROGRESS", to: "COMPLETED" },
      });
      expect(publishQueueUpdate).toHaveBeenCalledWith(id("desk"), "status");
      expect(pendingAfterTasks()).toBe(1);
    });

    it("treats Start on a waiting or notified ticket as a call, with its own time and your-turn alert", async () => {
      await addEntry("desk", "start-w");
      await addEntry("desk", "start-n", { status: "NOTIFIED", notifiedAt: new Date() });
      for (const name of ["start-w", "start-n"]) {
        vi.clearAllMocks();
        dropAfterTasks();
        expect(await move(name, { status: "IN_PROGRESS" })).toMatchObject({ ok: true });
        const calledAt = (await row(name)).calledAt;
        expect(calledAt).toBeInstanceOf(Date);
        await runAfterTasks();
        expect(dispatchCalledNotification).toHaveBeenCalledWith(db, id(name), calledAt);
      }
    });

    it("does not call again when a completed visit is reopened or a no-show is undone mid-visit", async () => {
      const calledAt = new Date(Date.now() - 60_000);
      await addEntry("desk", "reopen", { status: "COMPLETED", completedAt: new Date(), calledAt });
      await addEntry("desk", "undo-ns", { status: "NO_SHOW", calledAt });
      for (const name of ["reopen", "undo-ns"]) {
        expect(await move(name, { status: "IN_PROGRESS" })).toMatchObject({ ok: true });
        expect(await row(name)).toMatchObject({ status: "IN_PROGRESS", calledAt, completedAt: null });
        expect((await audits(id(name)))[0]?.action).toBe("QUEUE_STATUS_REVERSED");
      }
      await runAfterTasks();
      expect(dispatchCalledNotification).not.toHaveBeenCalled();
    });

    it("undoes a mis-tapped Start back to NOTIFIED for an alerted visitor, keeping the call's time", async () => {
      const calledAt = new Date(Date.now() - 60_000);
      await addEntry("desk", "undo-start", { status: "IN_PROGRESS", notifiedAt: new Date(), calledAt });
      expect(await move("undo-start", { status: "WAITING" })).toMatchObject({ ok: true, entry: { status: "NOTIFIED" } });
      expect((await row("undo-start")).calledAt).toEqual(calledAt);
      await runAfterTasks();
      expect(dispatchCalledNotification).not.toHaveBeenCalled();
    });

    it("removes an entry with the reason in its audit row", async () => {
      await addEntry("desk", "remove");
      expect(await move("remove", { status: "CANCELLED", reason: "Duplicate" })).toMatchObject({ ok: true });
      expect((await audits(id("remove")))[0]).toMatchObject({
        action: "QUEUE_ENTRY_REMOVED_BY_STAFF",
        metadata: { from: "WAITING", to: "CANCELLED", reason: "Duplicate" },
      });
    });

    it("refuses moves the rules don't allow, with their codes, and writes nothing", async () => {
      await addEntry("desk", "r-waiting");
      await addEntry("desk", "r-old-complete", { status: "COMPLETED", completedAt: new Date(Date.now() - 11 * 60_000) });
      await addEntry("desk", "r-yesterday", { status: "NO_SHOW", queueDate: yesterday() });
      await addEntry("desk", "r-anon", { status: "NO_SHOW", anonymizedAt: new Date() });
      await addEntry("desk", "r-late");
      await db.$executeRaw`UPDATE "QueueEntry" SET status = 'NO_SHOW', "updatedAt" = ${new Date(Date.now() - 31 * 60_000)} WHERE id = ${id("r-late")}`;

      expect(await move("r-waiting", { status: "COMPLETED" })).toEqual({
        ok: false,
        status: 409,
        code: "INVALID_TRANSITION",
        message: "Cannot transition queue entry from WAITING to COMPLETED",
      });
      expect(await move("r-waiting", { status: "IN_PROGRESS", expectedStatus: "NOTIFIED" })).toMatchObject({ code: "STATUS_CHANGED" });
      expect(await move("r-old-complete", { status: "IN_PROGRESS" })).toMatchObject({
        code: "UNDO_WINDOW_PASSED",
        message: "This visit was completed too long ago to reopen",
      });
      expect(await move("r-yesterday", { status: "WAITING" })).toMatchObject({ code: "NOT_TODAY" });
      expect(await move("r-late", { status: "WAITING" })).toMatchObject({ code: "BRING_BACK_WINDOW_PASSED" });
      expect(await move("r-anon", { status: "WAITING" })).toEqual({
        ok: false,
        status: 409,
        code: "INVALID_TRANSITION",
        message: "This visitor's account was deleted; their entry can't be reopened",
      });
      for (const name of ["r-waiting", "r-old-complete", "r-yesterday", "r-anon", "r-late"]) {
        expect(await audits(id(name))).toEqual([]);
      }
      expect(publishQueueUpdate).not.toHaveBeenCalled();
    });

    it("won't reactivate a visitor's entry while they hold another active ticket there today", async () => {
      await addEntry("desk", "rejoin-old", { status: "NO_SHOW", userId: id("meera") });
      await addEntry("desk", "rejoin-new", { userId: id("meera") });
      expect(await move("rejoin-old", { status: "WAITING" })).toMatchObject({ ok: false, code: "ALREADY_IN_QUEUE" });
      await db.queueEntry.update({ where: { id: id("rejoin-new") }, data: { status: "CANCELLED" } });
      expect(await move("rejoin-old", { status: "WAITING" })).toMatchObject({ ok: true, entry: { status: "WAITING" } });
    });

    it("sends a no-show to the end of the line with the next token and clears their alert", async () => {
      const entry = await addEntry("desk", "to-end", { status: "NO_SHOW", notifiedAt: new Date() });
      const moved = await move("to-end", { status: "WAITING", placement: "end" });
      const expected = (tokens.get("desk") ?? 0) + 1;
      tokens.set("desk", expected);
      expect(moved).toMatchObject({ ok: true, entry: { status: "WAITING", tokenNumber: expected, notifiedAt: null } });
      expect((await audits(id("to-end")))[0]?.metadata).toEqual({
        locationId: id("desk"),
        from: "NO_SHOW",
        to: "WAITING",
        placement: "end",
        fromTokenNumber: entry.tokenNumber,
        tokenNumber: expected,
      });
    });

    it("refuses a move read before another desk changed the entry (the claim fails), writing nothing", async () => {
      await addEntry("desk", "stale-move", { status: "IN_PROGRESS" });
      const existing = await findEntryToMove(db, id("stale-move"));
      await db.queueEntry.update({ where: { id: id("stale-move") }, data: { status: "COMPLETED", completedAt: new Date() } });
      expect(await moveEntry(db, existing!, { timezone: TZ }, { status: "NO_SHOW" }, id("owner"))).toEqual({
        ok: false,
        status: 409,
        code: "STATUS_CHANGED",
        message: "This entry was changed at another desk",
      });
      expect(await audits(id("stale-move"))).toEqual([]);
      expect(publishQueueUpdate).not.toHaveBeenCalled();
    });

    it("lets only one of two desks moving one entry at once win", async () => {
      await addEntry("desk", "contested", { status: "IN_PROGRESS" });
      const existing = (await findEntryToMove(db, id("contested")))!;
      const results = await Promise.all([
        moveEntry(db, existing, { timezone: TZ }, { status: "COMPLETED" }, id("owner")),
        moveEntry(db, existing, { timezone: TZ }, { status: "NO_SHOW" }, id("owner")),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.find((r) => !r.ok)).toMatchObject({ code: "STATUS_CHANGED" });
      expect(await audits(id("contested"))).toHaveLength(1);
    });

    it("never hands out one token twice when no-shows go to the end of the line while visitors join", async () => {
      await newLocation("race-end");
      await addEntry("race-end", "ns1", { status: "NO_SHOW" });
      await addEntry("race-end", "ns2", { status: "NO_SHOW" });
      const [a, b, c, d] = await Promise.all([
        move("ns1", { status: "WAITING", placement: "end" }),
        admitEntry(db, {
          locationId: id("race-end"),
          userId: id("asha"),
          patientName: "Asha",
          phoneNumber: "+919833333333",
          smsConsent: false,
          entryType: "ONLINE",
          actorId: id("asha"),
        }),
        move("ns2", { status: "WAITING", placement: "end" }),
        admitEntry(db, {
          locationId: id("race-end"),
          userId: id("kiran"),
          patientName: "Kiran",
          phoneNumber: "+919844444444",
          smsConsent: false,
          entryType: "ONLINE",
          actorId: id("kiran"),
        }),
      ]);
      for (const r of [a, b, c, d]) expect(r.ok).toBe(true);
      const rows = await db.queueEntry.findMany({ where: { locationId: id("race-end") }, select: { tokenNumber: true } });
      expect(rows.map((r) => r.tokenNumber).sort((x, y) => x - y)).toEqual([3, 4, 5, 6]);
    });
  });

  describe("cancelOwnEntry", () => {
    beforeAll(async () => {
      await newLocation("cancel");
    });

    it("cancels the holder's own active ticket, audits it and announces it", async () => {
      await addEntry("cancel", "mine", { userId: id("rohit") });
      const cancelled = await cancelOwnEntry(db, id("mine"), id("rohit"));
      expect(cancelled).toMatchObject({ ok: true, entry: { status: "CANCELLED", location: { name: "QM-188 cancel" } } });
      expect((await audits(id("mine")))[0]).toMatchObject({ actorId: id("rohit"), action: "QUEUE_ENTRY_CANCELLED" });
      expect(publishQueueUpdate).toHaveBeenCalledWith(id("cancel"), "cancelled");
      expect(pendingAfterTasks()).toBe(1);
    });

    it("answers another visitor's entry exactly like an unknown one", async () => {
      await addEntry("cancel", "theirs", { userId: id("meera") });
      const unknown = await cancelOwnEntry(db, id("nope"), id("rohit"));
      expect(unknown).toEqual({ ok: false, status: 404, code: "ENTRY_NOT_FOUND", message: "Queue entry not found" });
      expect(await cancelOwnEntry(db, id("theirs"), id("rohit"))).toEqual(unknown);
      expect((await row("theirs")).status).toBe("WAITING");
    });

    it("refuses a ticket that is no longer active, whether it was before the read or became so after it", async () => {
      await addEntry("cancel", "done", { userId: id("rohit"), status: "COMPLETED" });
      expect(await cancelOwnEntry(db, id("done"), id("rohit"))).toEqual({
        ok: false,
        status: 409,
        code: "INVALID_TRANSITION",
        message: "Cannot cancel queue entry in status COMPLETED",
      });

      await addEntry("cancel", "cancel-raced", { userId: id("rohit") });
      const visitor = racing("root", "findUnique", () =>
        db.queueEntry.update({ where: { id: id("cancel-raced") }, data: { status: "COMPLETED" } }),
      );
      expect(await cancelOwnEntry(visitor, id("cancel-raced"), id("rohit"))).toEqual({
        ok: false,
        status: 409,
        code: "INVALID_TRANSITION",
        message: "Queue entry is no longer active",
      });
      expect(await audits(id("cancel-raced"))).toEqual([]);
    });
  });

  describe("closeDay", () => {
    it("expires earlier days and today's waiting tickets, keeps the visit in progress, audits and announces", async () => {
      await newLocation("close");
      await addEntry("close", "old", { queueDate: yesterday() });
      await addEntry("close", "w1");
      await addEntry("close", "n1", { status: "NOTIFIED", notifiedAt: new Date() });
      await addEntry("close", "serving", { status: "IN_PROGRESS" });

      const closed = await closeDay(db, { id: id("close"), timezone: TZ }, id("owner"));
      expect(closed.expired).toBe(2);
      expect(closed.location.closedOn).toEqual(today());
      expect((await row("old")).status).toBe("EXPIRED");
      expect((await row("w1")).status).toBe("EXPIRED");
      expect((await row("n1")).status).toBe("EXPIRED");
      expect((await row("serving")).status).toBe("IN_PROGRESS");
      expect((await audits(id("close"))).map((a) => a.action)).toEqual(["QUEUE_DAY_EXPIRED", "QUEUE_DAY_CLOSED"]);
      expect(publishQueueUpdate).toHaveBeenLastCalledWith(id("close"), "status");
    });

    it("leaves no ticket waiting when a visitor joins while the day closes", async () => {
      await newLocation("close-race");
      const [joined] = await Promise.all([
        admitEntry(db, {
          locationId: id("close-race"),
          userId: id("dev"),
          patientName: "Dev",
          phoneNumber: "+919866666666",
          smsConsent: false,
          entryType: "ONLINE",
          actorId: id("dev"),
        }),
        closeDay(db, { id: id("close-race"), timezone: TZ }, id("owner")),
      ]);
      // Either the join landed first and the close expired it, or it saw the closed day.
      if (!joined.ok) expect(joined.code).toBe("QUEUE_CLOSED");
      expect(await db.queueEntry.count({ where: { locationId: id("close-race"), status: { in: ["WAITING", "NOTIFIED"] } } })).toBe(0);
    });
  });
});
