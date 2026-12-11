import { describe, expect, it, vi } from "vitest";
import { ACTIVE_TICKET_LIMIT_MESSAGE, MAX_ACTIVE_TICKETS } from "@qm/shared";
import { allocateQueueEntry } from "./token";
import { getLocationQueueDate } from "./date";
import { expireStaleEntries } from "./expire";

// Day-close expiry (QM-62) has its own tests (lib/queue/expire.test.ts); stub it here.
vi.mock("./expire", () => ({
  expireStaleEntries: vi.fn(async () => ({ expired: 0 })),
  expireLocationEntries: vi.fn(async () => ({ expired: 0 })),
}));

interface MockTxOptions {
  lockedLocations?: Array<{
    id: string;
    name: string;
    timezone: string;
    isQueueOpen: boolean;
    deletedAt: Date | null;
    closedOn?: Date | null;
  }>;
  existingByKey?: {
    id: string;
    locationId: string;
    userId: string | null;
    queueDate: Date;
    tokenNumber: number;
    patientName: string;
    entryType: "ONLINE" | "WALK_IN";
    status: "WAITING" | "NOTIFIED" | "IN_PROGRESS" | "COMPLETED" | "NO_SHOW" | "CANCELLED";
    createdAt: Date;
  } | null;
  duplicate?: { id: string } | null;
  /** The visitor's active tickets at every clinic (QM-74), with their clinic's timezone. */
  heldTickets?: Array<{ queueDate: Date; location: { timezone: string } }>;
  maxTokenNumber?: number | null;
  positionAheadCount?: number;
}

function createMockPrisma(opts: MockTxOptions) {
  const auditCreate = vi.fn().mockResolvedValue({ id: "audit-1" });
  const entryCreate = vi.fn().mockImplementation(({ data }) =>
    Promise.resolve({
      id: "entry-new",
      ...data,
      createdAt: new Date("2026-04-12T10:00:00.000Z"),
    }),
  );

  const tx = {
    $queryRaw: vi.fn().mockResolvedValue((opts.lockedLocations ?? []).map((l) => ({ closedOn: null, ...l }))),
    queueEntry: {
      findUnique: vi.fn().mockResolvedValue(opts.existingByKey ?? null),
      findFirst: vi.fn().mockResolvedValue(opts.duplicate ?? null),
      findMany: vi.fn().mockResolvedValue(opts.heldTickets ?? []),
      aggregate: vi.fn().mockResolvedValue({
        _max: { tokenNumber: opts.maxTokenNumber ?? null },
      }),
      create: entryCreate,
      count: vi.fn().mockResolvedValue(opts.positionAheadCount ?? 0),
    },
    auditLog: {
      create: auditCreate,
    },
  };

  return {
    prisma: {
      $transaction: vi.fn().mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx)),
    } as never,
    tx,
  };
}

describe("allocateQueueEntry", () => {
  it("returns 404 when location is missing or soft-deleted", async () => {
    const { prisma } = createMockPrisma({ lockedLocations: [] });
    const res = await allocateQueueEntry(prisma, {
      locationId: "loc-missing",
      userId: "user-1",
      patientName: "Alice",
      phoneNumber: "+14155551234",
      smsConsent: true,
      entryType: "ONLINE",
    });
    expect(res).toMatchObject({ ok: false, status: 404, code: "LOCATION_NOT_FOUND" });

    const { prisma: deletedPrisma } = createMockPrisma({
      lockedLocations: [
        {
          id: "loc-1",
          name: "Clinic",
          timezone: "UTC",
          isQueueOpen: true,
          deletedAt: new Date(),
        },
      ],
    });
    const resDeleted = await allocateQueueEntry(deletedPrisma, {
      locationId: "loc-1",
      userId: "user-1",
      patientName: "Alice",
      phoneNumber: "+14155551234",
      smsConsent: true,
      entryType: "ONLINE",
    });
    expect(resDeleted).toMatchObject({ ok: false, status: 404, code: "LOCATION_NOT_FOUND" });
  });

  it("replays matching idempotencyKey and returns 0 positionAhead when inactive", async () => {
    const { prisma } = createMockPrisma({
      lockedLocations: [
        { id: "loc-1", name: "Clinic", timezone: "UTC", isQueueOpen: true, deletedAt: null },
      ],
      existingByKey: {
        id: "entry-1",
        locationId: "loc-1",
        userId: "user-1",
        queueDate: new Date("2026-04-12T00:00:00.000Z"),
        tokenNumber: 5,
        patientName: "Alice",
        entryType: "ONLINE",
        status: "CANCELLED",
        createdAt: new Date("2026-04-12T08:00:00.000Z"),
      },
      positionAheadCount: 3,
    });

    const res = await allocateQueueEntry(prisma, {
      locationId: "loc-1",
      userId: "user-1",
      patientName: "Alice",
      phoneNumber: "+14155551234",
      smsConsent: true,
      entryType: "ONLINE",
      idempotencyKey: "key-1",
    });
    expect(res).toMatchObject({ ok: true, replayed: true, positionAhead: 0 });
  });

  it("rejects idempotencyKey belonging to another user or location (IDOR protection)", async () => {
    const { prisma } = createMockPrisma({
      lockedLocations: [
        { id: "loc-1", name: "Clinic", timezone: "UTC", isQueueOpen: true, deletedAt: null },
      ],
      existingByKey: {
        id: "entry-1",
        locationId: "loc-1",
        userId: "user-A",
        queueDate: new Date("2026-04-12T00:00:00.000Z"),
        tokenNumber: 1,
        patientName: "Alice",
        entryType: "ONLINE",
        status: "WAITING",
        createdAt: new Date("2026-04-12T08:00:00.000Z"),
      },
    });

    const res = await allocateQueueEntry(prisma, {
      locationId: "loc-1",
      userId: "user-B",
      patientName: "Bob",
      phoneNumber: "+14155550000",
      smsConsent: true,
      entryType: "ONLINE",
      idempotencyKey: "key-shared",
    });
    expect(res).toMatchObject({ ok: false, status: 409, code: "IDEMPOTENCY_KEY_CONFLICT" });
  });

  it("returns 409 QUEUE_CLOSED when location queue is closed", async () => {
    const { prisma } = createMockPrisma({
      lockedLocations: [
        { id: "loc-1", name: "Clinic", timezone: "UTC", isQueueOpen: false, deletedAt: null },
      ],
    });

    const res = await allocateQueueEntry(prisma, {
      locationId: "loc-1",
      userId: "user-1",
      patientName: "Alice",
      phoneNumber: "+14155551234",
      smsConsent: true,
      entryType: "ONLINE",
    });
    expect(res).toMatchObject({ ok: false, status: 409, code: "QUEUE_CLOSED" });
  });

  // QM-67: Close day stops joins for that queue day only.
  it("returns 409 QUEUE_CLOSED while the location is closed for today, and allocates again the next day", async () => {
    const join = (closedOn: Date) => {
      const { prisma } = createMockPrisma({
        lockedLocations: [
          { id: "loc-1", name: "Clinic", timezone: "UTC", isQueueOpen: true, deletedAt: null, closedOn },
        ],
      });
      return allocateQueueEntry(prisma, {
        locationId: "loc-1",
        userId: "user-1",
        patientName: "Alice",
        phoneNumber: "+14155551234",
        smsConsent: true,
        entryType: "ONLINE",
      });
    };
    const today = getLocationQueueDate("UTC");
    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);

    expect(await join(today)).toMatchObject({ ok: false, status: 409, code: "QUEUE_CLOSED" });
    expect(await join(yesterday)).toMatchObject({ ok: true, entry: { tokenNumber: 1 } });
  });

  it("returns 409 ALREADY_IN_QUEUE when user already has an active entry today", async () => {
    const { prisma } = createMockPrisma({
      lockedLocations: [
        { id: "loc-1", name: "Clinic", timezone: "UTC", isQueueOpen: true, deletedAt: null },
      ],
      duplicate: { id: "entry-existing" },
    });

    const res = await allocateQueueEntry(prisma, {
      locationId: "loc-1",
      userId: "user-1",
      patientName: "Alice",
      phoneNumber: "+14155551234",
      smsConsent: true,
      entryType: "ONLINE",
    });
    expect(res).toMatchObject({ ok: false, status: 409, code: "ALREADY_IN_QUEUE" });
  });

  it("allocates MAX(tokenNumber)+1, computes positionAhead, and writes AuditLog", async () => {
    const { prisma, tx } = createMockPrisma({
      lockedLocations: [
        { id: "loc-1", name: "Clinic", timezone: "UTC", isQueueOpen: true, deletedAt: null },
      ],
      maxTokenNumber: 7,
      positionAheadCount: 2,
    });

    const res = await allocateQueueEntry(prisma, {
      locationId: "loc-1",
      userId: "user-1",
      patientName: "Alice",
      phoneNumber: "+14155551234",
      smsConsent: true,
      entryType: "ONLINE",
      idempotencyKey: "key-new",
    });

    expect(res).toMatchObject({
      ok: true,
      replayed: false,
      positionAhead: 2,
      entry: { tokenNumber: 8, locationName: "Clinic", status: "WAITING" },
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: "user-1",
        action: "QUEUE_JOINED",
        entityType: "QueueEntry",
      }),
    });
    // QM-62: allocation expires earlier days inside its own transaction, publishing after commit.
    expect(expireStaleEntries).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ id: "loc-1", timezone: "UTC" }),
      { publish: false },
    );
  });
});

describe("active ticket cap across clinics (QM-74)", () => {
  const openClinic = [{ id: "loc-4", name: "Fourth Clinic", timezone: "UTC", isQueueOpen: true, deletedAt: null }];
  const today = () => getLocationQueueDate("UTC");
  const live = (n: number) => Array.from({ length: n }, () => ({ queueDate: today(), location: { timezone: "UTC" } }));
  const onlineJoin = (prisma: never, extra: Partial<Parameters<typeof allocateQueueEntry>[1]> = {}) =>
    allocateQueueEntry(prisma, {
      locationId: "loc-4",
      userId: "user-1",
      patientName: "Alice",
      phoneNumber: "+14155551234",
      smsConsent: false,
      entryType: "ONLINE",
      ...extra,
    });

  it("caps a visitor at 3 active tickets", () => {
    expect(MAX_ACTIVE_TICKETS).toBe(3);
    expect(ACTIVE_TICKET_LIMIT_MESSAGE).toBe("You can hold up to 3 tickets at once. Leave one to join another.");
  });

  it("lets a visitor with fewer than the cap join", async () => {
    const { prisma, tx } = createMockPrisma({ lockedLocations: openClinic, heldTickets: live(MAX_ACTIVE_TICKETS - 1) });
    expect(await onlineJoin(prisma)).toMatchObject({ ok: true, replayed: false });
    expect(tx.queueEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "user-1", status: { in: ["WAITING", "NOTIFIED", "IN_PROGRESS"] } },
      }),
    );
  });

  it("refuses a join past the cap with ACTIVE_TICKET_LIMIT and creates nothing", async () => {
    const { prisma, tx } = createMockPrisma({ lockedLocations: openClinic, heldTickets: live(MAX_ACTIVE_TICKETS) });
    expect(await onlineJoin(prisma)).toEqual({
      ok: false,
      status: 409,
      code: "ACTIVE_TICKET_LIMIT",
      message: ACTIVE_TICKET_LIMIT_MESSAGE,
      details: { limit: MAX_ACTIVE_TICKETS },
    });
    expect(tx.queueEntry.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("doesn't count a ticket left over from an earlier queue day of its clinic", async () => {
    const yesterday = new Date(today().getTime() - 24 * 60 * 60 * 1000);
    const { prisma } = createMockPrisma({
      lockedLocations: openClinic,
      heldTickets: [...live(MAX_ACTIVE_TICKETS - 1), { queueDate: yesterday, location: { timezone: "UTC" } }],
    });
    expect(await onlineJoin(prisma)).toMatchObject({ ok: true });
  });

  it("serializes a visitor's joins on a per-account lock taken before the clinic's row lock", async () => {
    const { prisma, tx } = createMockPrisma({ lockedLocations: openClinic });
    await onlineJoin(prisma);
    const [lockSql, lockKey] = tx.$queryRaw.mock.calls[0] as [TemplateStringsArray, string];
    expect(lockSql.join("?")).toContain("pg_advisory_xact_lock");
    expect(lockKey).toBe("active-tickets:user-1");
    expect((tx.$queryRaw.mock.calls[1] as [TemplateStringsArray])[0].join("?")).toContain('FROM "ServiceLocation"');
  });

  it("replays a retried join at the cap as the existing ticket", async () => {
    const { prisma, tx } = createMockPrisma({
      lockedLocations: openClinic,
      heldTickets: live(MAX_ACTIVE_TICKETS),
      existingByKey: {
        id: "entry-3",
        locationId: "loc-4",
        userId: "user-1",
        queueDate: today(),
        tokenNumber: 4,
        patientName: "Alice",
        entryType: "ONLINE",
        status: "WAITING",
        createdAt: new Date(),
      },
    });
    expect(await onlineJoin(prisma, { idempotencyKey: "key-3" })).toMatchObject({
      ok: true,
      replayed: true,
      entry: { id: "entry-3" },
    });
    expect(tx.queueEntry.create).not.toHaveBeenCalled();
  });

  it("locks the idempotency key after the account and before the clinic's row (QM-173)", async () => {
    // Each raw query as the key it locks, or "clinic row" for the location's FOR UPDATE.
    const locks = (calls: unknown[][]) =>
      calls.map(([sql, param]) => {
        const text = (sql as TemplateStringsArray).join("?");
        if (text.includes("pg_advisory_xact_lock(hashtext(")) return param;
        if (text.includes("pg_advisory_xact_lock(173, hashtext(")) return `key ${String(param)}`;
        return text.includes('FROM "ServiceLocation"') && text.includes("FOR UPDATE") ? "clinic row" : text;
      });

    const join = createMockPrisma({ lockedLocations: openClinic });
    await onlineJoin(join.prisma, { idempotencyKey: "join:user-1:k" });
    expect(locks(join.tx.$queryRaw.mock.calls)).toEqual(["active-tickets:user-1", "key join:user-1:k", "clinic row"]);

    const walkIn = createMockPrisma({ lockedLocations: openClinic });
    await onlineJoin(walkIn.prisma, { userId: null, entryType: "WALK_IN", idempotencyKey: "walkin:staff-1:k" });
    expect(locks(walkIn.tx.$queryRaw.mock.calls)).toEqual(["key walkin:staff-1:k", "clinic row"]);
  });

  it("leaves desk walk-ins alone: no account, no lock, no cap", async () => {
    const { prisma, tx } = createMockPrisma({ lockedLocations: openClinic, heldTickets: live(MAX_ACTIVE_TICKETS) });
    const res = await onlineJoin(prisma, { userId: null, entryType: "WALK_IN", actorId: "operator-1" });
    expect(res).toMatchObject({ ok: true, entry: { entryType: "WALK_IN" } });
    expect(tx.queueEntry.findMany).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });
});
