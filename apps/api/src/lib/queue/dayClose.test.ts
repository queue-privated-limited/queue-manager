import { describe, expect, it, vi } from "vitest";
import { closeQueueDay, isClosedForToday, reopenQueueDay, toLocationDto } from "./dayClose";

const KOLKATA = { id: "loc_1", timezone: "Asia/Kolkata" };
// 2026-12-08 10:00 IST: the current queue day is 8 December.
const NOW = new Date("2026-12-08T04:30:00.000Z");
const TODAY = new Date("2026-12-08T00:00:00.000Z");

function mockPrisma(expired: number) {
  const $queryRaw = vi.fn(async () => [{ id: "loc_1" }]);
  const updateMany = vi.fn(async (_args: unknown) => ({ count: expired }));
  const update = vi.fn(async ({ data }: { data: { closedOn: Date | null } }) => ({
    id: "loc_1",
    organizationId: "org_1",
    name: "OPD",
    address: null,
    timezone: "Asia/Kolkata",
    isQueueOpen: true,
    notifyThreshold: 2,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    closedOn: data.closedOn,
  }));
  const create = vi.fn(async (_args: unknown) => ({}));
  const tx = { $queryRaw, queueEntry: { updateMany }, serviceLocation: { update }, auditLog: { create } };
  const $transaction = vi.fn(async (work: (t: typeof tx) => Promise<unknown>) => work(tx));
  return { prisma: { $transaction } as never, $transaction, $queryRaw, updateMany, update, create };
}

// QM-67: Close day ends today's queue; it opens again by itself on the next queue day.
describe("isClosedForToday", () => {
  it("is closed while closedOn is the location's current queue day", () => {
    expect(isClosedForToday({ timezone: "Asia/Kolkata", closedOn: TODAY }, NOW)).toBe(true);
  });

  it("is open again once the location's queue day has moved on", () => {
    const nextMorning = new Date("2026-12-09T04:30:00.000Z"); // 10:00 IST on 9 December
    expect(isClosedForToday({ timezone: "Asia/Kolkata", closedOn: TODAY }, nextMorning)).toBe(false);
  });

  it("stays closed until 04:00 local, when the queue day changes", () => {
    const lateNight = new Date("2026-12-08T21:00:00.000Z"); // 02:30 IST on 9 December
    const afterFour = new Date("2026-12-08T22:45:00.000Z"); // 04:15 IST on 9 December
    expect(isClosedForToday({ timezone: "Asia/Kolkata", closedOn: TODAY }, lateNight)).toBe(true);
    expect(isClosedForToday({ timezone: "Asia/Kolkata", closedOn: TODAY }, afterFour)).toBe(false);
  });

  it("is open when the day was never closed", () => {
    expect(isClosedForToday({ timezone: "Asia/Kolkata", closedOn: null }, NOW)).toBe(false);
  });
});

describe("toLocationDto", () => {
  it("reports closedForToday and keeps the manual open flag as it is", () => {
    const row = {
      id: "loc_1",
      organizationId: "org_1",
      name: "OPD",
      address: null,
      timezone: "Asia/Kolkata",
      isQueueOpen: true,
      notifyThreshold: 2,
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      closedOn: TODAY,
    };
    expect(toLocationDto(row, NOW)).toEqual({
      id: "loc_1",
      organizationId: "org_1",
      name: "OPD",
      address: null,
      timezone: "Asia/Kolkata",
      isQueueOpen: true,
      closedForToday: true,
      notifyThreshold: 2,
      createdAt: "2026-12-01T00:00:00.000Z",
    });
  });
});

describe("closeQueueDay", () => {
  it("expires today's waiting and notified tickets, closes the day and audits the actor, in one transaction", async () => {
    const { prisma, $transaction, $queryRaw, updateMany, update, create } = mockPrisma(4);
    const result = await closeQueueDay(prisma, KOLKATA, "op_1", NOW);

    expect($transaction).toHaveBeenCalledTimes(1);
    // The location row is locked so a join can't slip in between the expiry and the close.
    expect($queryRaw).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { locationId: "loc_1", queueDate: TODAY, status: { in: ["WAITING", "NOTIFIED"] } },
      data: { status: "EXPIRED" },
    });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "loc_1" }, data: { closedOn: TODAY } }));
    expect(create).toHaveBeenCalledWith({
      data: {
        actorId: "op_1",
        action: "QUEUE_DAY_CLOSED",
        entityType: "ServiceLocation",
        entityId: "loc_1",
        metadata: { expired: 4, queueDate: "2026-12-08" },
      },
    });
    expect(result.expired).toBe(4);
    expect(result.location.closedOn).toEqual(TODAY);
  });

  it("leaves the patient being served alone", async () => {
    const { prisma, updateMany } = mockPrisma(0);
    await closeQueueDay(prisma, KOLKATA, "op_1", NOW);
    const where = (updateMany.mock.calls[0]![0] as { where: { status: { in: string[] } } }).where;
    expect(where.status.in).not.toContain("IN_PROGRESS");
  });
});

describe("reopenQueueDay", () => {
  it("clears the close and audits the actor", async () => {
    const { prisma, update, create, updateMany } = mockPrisma(0);
    const location = await reopenQueueDay(prisma, KOLKATA, "sp_1");

    expect(update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "loc_1" }, data: { closedOn: null } }));
    expect(create).toHaveBeenCalledWith({
      data: { actorId: "sp_1", action: "QUEUE_DAY_REOPENED", entityType: "ServiceLocation", entityId: "loc_1" },
    });
    expect(updateMany).not.toHaveBeenCalled();
    expect(location.closedOn).toBeNull();
  });
});
