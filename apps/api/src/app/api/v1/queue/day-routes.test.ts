import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import * as events from "@/lib/queue/events";
import { getLocationQueueDate } from "@/lib/queue/date";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { POST as closeDayPost } from "./close-day/route";
import { POST as reopenPost } from "./reopen/route";

// Earlier-day expiry (QM-62) has its own tests (lib/queue/expire.test.ts); stub it here.
vi.mock("@/lib/queue/expire", () => ({
  expireStaleEntries: vi.fn(async () => ({ expired: 0 })),
  expireLocationEntries: vi.fn(async () => ({ expired: 0 })),
}));

const LOCATION = {
  id: "loc_1",
  organizationId: "org_1",
  name: "Andheri West OPD",
  address: null,
  timezone: "Asia/Kolkata",
  isQueueOpen: true,
  notifyThreshold: 2,
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
  deletedAt: null,
  closedOn: null as Date | null,
};

function mockDb({ assigned = true, expired = 3, location = LOCATION as typeof LOCATION | null } = {}) {
  const updateMany = vi.fn(async (_args: unknown) => ({ count: expired }));
  const update = vi.fn(async ({ data }: { data: { closedOn: Date | null } }) => ({ ...LOCATION, ...data }));
  const auditCreate = vi.fn(async (_args: unknown) => ({}));
  const db = {
    $queryRaw: vi.fn(async () => [{ id: "loc_1" }]),
    serviceLocation: { findFirst: vi.fn(async () => location), update },
    // The assignment query brings its location along (QM-130).
    locationOperator: { findFirst: vi.fn(async () => (assigned && location ? { id: "lo_1", location } : null)) },
    queueEntry: { updateMany },
    auditLog: { create: auditCreate },
    $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(db)),
  };
  vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db as unknown as ReturnType<typeof prismaModule.getPrisma>);
  return { updateMany, update, auditCreate };
}

async function tokenFor(role: "USER" | "OPERATOR" | "SERVICE_PROVIDER", organizationId?: string) {
  const { token } = await signAccessToken({ sub: `${role}_1`, email: "a@clinic.example", role, organizationId });
  return token;
}

function post(path: string, token: string | null, body: unknown = { locationId: "loc_1" }) {
  return new Request(`http://localhost/api/v1/queue/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

// QM-67: the desk and the provider can end the day and reopen it.
describe("POST /queue/close-day and /queue/reopen", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
  });

  it.each([
    ["close-day", closeDayPost],
    ["reopen", reopenPost],
  ] as const)("%s: needs a signed-in staff member with access to the location", async (path, handler) => {
    const { updateMany, update } = mockDb({ assigned: false });

    expect((await handler(post(path, null))).status).toBe(401);
    expect((await handler(post(path, await tokenFor("USER")))).status).toBe(403);
    // An operator who isn't (or is no longer) assigned here, and a provider from another
    // organization, get the answer for an unknown location (QM-130).
    expect((await handler(post(path, await tokenFor("OPERATOR")))).status).toBe(404);
    expect((await handler(post(path, await tokenFor("SERVICE_PROVIDER", "org_other")))).status).toBe(404);
    expect((await handler(post(path, await tokenFor("SERVICE_PROVIDER", "org_1"), {}))).status).toBe(400);

    expect(updateMany).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("close-day: 404 for a location that doesn't exist", async () => {
    mockDb({ location: null });
    const res = await closeDayPost(post("close-day", await tokenFor("SERVICE_PROVIDER", "org_1")));
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("LOCATION_NOT_FOUND");
  });

  it("close-day: an assigned operator closes today, expiring the tickets still waiting", async () => {
    const publish = vi.spyOn(events, "publishQueueUpdate").mockImplementation(() => undefined);
    const { updateMany, update, auditCreate } = mockDb({ expired: 3 });
    const today = getLocationQueueDate("Asia/Kolkata");

    const res = await closeDayPost(post("close-day", await tokenFor("OPERATOR")));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.expired).toBe(3);
    // The manual open flag keeps its meaning; the day is what closed.
    expect(body.location).toMatchObject({ id: "loc_1", isQueueOpen: true, closedForToday: true });

    expect(updateMany).toHaveBeenCalledWith({
      where: { locationId: "loc_1", queueDate: today, status: { in: ["WAITING", "NOTIFIED"] } },
      data: { status: "EXPIRED" },
    });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: { closedOn: today } }));
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorId: "OPERATOR_1", action: "QUEUE_DAY_CLOSED", entityId: "loc_1" }),
    });
    expect(publish).toHaveBeenCalledWith("loc_1", "status");
  });

  it("reopen: the owning provider reopens the same day", async () => {
    const publish = vi.spyOn(events, "publishQueueUpdate").mockImplementation(() => undefined);
    const { update, updateMany, auditCreate } = mockDb();

    const res = await reopenPost(post("reopen", await tokenFor("SERVICE_PROVIDER", "org_1")));
    expect(res.status).toBe(200);
    expect((await res.json()).location).toMatchObject({ id: "loc_1", closedForToday: false });

    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: { closedOn: null } }));
    expect(updateMany).not.toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorId: "SERVICE_PROVIDER_1", action: "QUEUE_DAY_REOPENED" }),
    });
    expect(publish).toHaveBeenCalledWith("loc_1", "status");
  });
});
