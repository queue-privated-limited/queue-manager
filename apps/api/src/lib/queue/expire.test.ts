import { beforeEach, describe, expect, it, vi } from "vitest";
import * as events from "./events";
import { expireLocationEntries, expireStaleEntries } from "./expire";

function mockDb(count: number) {
  const updateMany = vi.fn(async (_args: unknown) => ({ count }));
  const create = vi.fn(async (_args: unknown) => ({}));
  return { db: { queueEntry: { updateMany }, auditLog: { create } }, updateMany, create };
}

const KOLKATA = { id: "loc_1", timezone: "Asia/Kolkata" };

// QM-62: tickets left at the end of a clinic day are closed out instead of staying "active" forever.
describe("expireStaleEntries", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("expires active entries from before the location's current queue day, with an audit row and a live refresh", async () => {
    const publish = vi.spyOn(events, "publishQueueUpdate").mockImplementation(() => undefined);
    const { db, updateMany, create } = mockDb(3);
    // 2026-12-06 10:00 IST: the current queue day is 6 December.
    const result = await expireStaleEntries(db as never, KOLKATA, { now: new Date("2026-12-06T04:30:00.000Z") });

    expect(result).toEqual({ expired: 3 });
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        locationId: "loc_1",
        queueDate: { lt: new Date("2026-12-06T00:00:00.000Z") },
        status: { in: ["WAITING", "NOTIFIED", "IN_PROGRESS"] },
      },
      data: { status: "EXPIRED" },
    });
    expect(create).toHaveBeenCalledWith({
      data: {
        actorId: null,
        action: "QUEUE_DAY_EXPIRED",
        entityType: "ServiceLocation",
        entityId: "loc_1",
        metadata: { expired: 3, before: "2026-12-06" },
      },
    });
    expect(publish).toHaveBeenCalledWith("loc_1", "status");
  });

  it("does nothing else when there is nothing to expire (the common case on every request)", async () => {
    const publish = vi.spyOn(events, "publishQueueUpdate").mockImplementation(() => undefined);
    const { db, create } = mockDb(0);
    expect(await expireStaleEntries(db as never, KOLKATA)).toEqual({ expired: 0 });
    expect(create).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("keeps last night's queue alive until 04:00 local (a clinic running late)", async () => {
    const { db, updateMany } = mockDb(0);
    // 01:30 IST on 6 December is still the 5 December queue day.
    await expireStaleEntries(db as never, KOLKATA, { now: new Date("2026-12-05T20:00:00.000Z") });
    expect(updateMany.mock.calls[0]![0]).toMatchObject({
      where: { queueDate: { lt: new Date("2026-12-05T00:00:00.000Z") } },
    });
  });

  it("with the root client, writes the update and its audit row in one transaction", async () => {
    vi.spyOn(events, "publishQueueUpdate").mockImplementation(() => undefined);
    const { db, updateMany, create } = mockDb(2);
    const $transaction = vi.fn(async (work: (tx: typeof db) => Promise<unknown>) => work(db));
    await expireStaleEntries({ ...db, $transaction, $connect: vi.fn() } as never, KOLKATA);
    expect($transaction).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
  });

  // Prisma 7 transaction clients still expose $transaction (nested transactions), but not $connect.
  it("runs directly on a caller's transaction client instead of opening a nested one", async () => {
    vi.spyOn(events, "publishQueueUpdate").mockImplementation(() => undefined);
    const { db, updateMany } = mockDb(1);
    const $transaction = vi.fn();
    await expireStaleEntries({ ...db, $transaction } as never, KOLKATA, { publish: false });
    expect($transaction).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it("inside a caller's transaction, can leave publishing until after commit", async () => {
    const publish = vi.spyOn(events, "publishQueueUpdate").mockImplementation(() => undefined);
    const { db } = mockDb(4);
    expect(await expireStaleEntries(db as never, KOLKATA, { publish: false })).toEqual({ expired: 4 });
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("expireLocationEntries", () => {
  it("expires every active entry of a deleted location, whatever the date, with an audit row", async () => {
    const publish = vi.spyOn(events, "publishQueueUpdate").mockImplementation(() => undefined);
    const { db, updateMany, create } = mockDb(2);
    expect(await expireLocationEntries(db as never, "loc_1")).toEqual({ expired: 2 });
    expect(updateMany).toHaveBeenCalledWith({
      where: { locationId: "loc_1", status: { in: ["WAITING", "NOTIFIED", "IN_PROGRESS"] } },
      data: { status: "EXPIRED" },
    });
    expect(create).toHaveBeenCalledWith({
      data: {
        actorId: null,
        action: "QUEUE_ENTRIES_EXPIRED_LOCATION_DELETED",
        entityType: "ServiceLocation",
        entityId: "loc_1",
        metadata: { expired: 2 },
      },
    });
    // The delete route publishes after its transaction commits.
    expect(publish).not.toHaveBeenCalled();
  });
});
