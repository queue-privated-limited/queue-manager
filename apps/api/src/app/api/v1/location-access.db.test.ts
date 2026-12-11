import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { getLocationQueueDate } from "@/lib/queue/date";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { dropAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { POST as inviteOperatorPost } from "./auth/invite-operator/route";
import { GET as insightsGet } from "./insights/route";
import { DELETE as locationDelete, PATCH as locationPatch } from "./locations/[id]/route";
import { GET as operatorsGet } from "./locations/[id]/operators/route";
import { DELETE as operatorDelete } from "./locations/[id]/operators/[userId]/route";
import { GET as notificationsGet } from "./queue/[id]/notifications/route";
import { PATCH as statusPatch } from "./queue/[id]/status/route";
import { POST as callNextPost } from "./queue/call-next/route";
import { POST as closeDayPost } from "./queue/close-day/route";
import { GET as liveGet } from "./queue/live/route";
import { POST as reopenPost } from "./queue/reopen/route";
import { GET as streamGet } from "./queue/stream/route";
import { POST as walkInPost } from "./queue/walk-in/route";

vi.mock("@/lib/queue/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/queue/events")>()),
  publishQueueUpdate: vi.fn(),
}));

/**
 * QM-130 against a real Postgres: a staff or owner route answers a location (or a queue entry at
 * a location) the caller can't manage exactly as it answers an id that doesn't exist: same
 * status, code and body. Otherwise any signed-in owner could tell which ids exist. Runs only when
 * TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm130${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const UNKNOWN_LOCATION = id("no_such_location");
const UNKNOWN_ENTRY = id("no_such_entry");

it.runIf(!url && process.env.CI)("needs TEST_DATABASE_URL in CI", () => {
  throw new Error("TEST_DATABASE_URL is not set, so the location access database test cannot run");
});

type Caller = "owner" | "operator";
type Answer = { status: number; body: unknown };

describe.skipIf(!url)("a location the caller can't manage answers like an unknown one (QM-130)", () => {
  let db: PrismaClient;
  const orgs = { mine: id("org_mine"), other: id("org_other") } as const;
  const loc = {
    mine: id("loc_mine"),
    /** In the caller's clinic, but the operator isn't assigned to it. */
    unassigned: id("loc_unassigned"),
    other: id("loc_other"),
  } as const;
  const otherEntry = id("entry_other");
  const unassignedEntry = id("entry_unassigned");

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.createMany({
      data: [
        { id: orgs.mine, name: "QM-130 Mine", slug: orgs.mine, reviewStatus: "APPROVED" },
        { id: orgs.other, name: "QM-130 Other", slug: orgs.other, reviewStatus: "APPROVED" },
      ],
    });
    await db.user.createMany({
      data: [
        { id: id("owner"), name: "Owner", email: `${id("owner")}@qm130.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
        { id: id("operator"), name: "Desk", email: `${id("operator")}@qm130.example`, passwordHash: "x", role: "OPERATOR", operatorOrganizationId: orgs.mine },
        { id: id("other_operator"), name: "Other desk", email: `${id("other_operator")}@qm130.example`, passwordHash: "x", role: "OPERATOR", operatorOrganizationId: orgs.other },
      ],
    });
    await db.serviceProviderProfile.create({ data: { userId: id("owner"), organizationId: orgs.mine, category: "Clinic" } });
    await db.serviceLocation.createMany({
      data: [
        { id: loc.mine, organizationId: orgs.mine, name: `${run} mine`, timezone: "Asia/Kolkata" },
        { id: loc.unassigned, organizationId: orgs.mine, name: `${run} unassigned`, timezone: "Asia/Kolkata" },
        { id: loc.other, organizationId: orgs.other, name: `${run} other`, timezone: "Asia/Kolkata" },
      ],
    });
    await db.locationOperator.createMany({
      data: [
        { userId: id("operator"), locationId: loc.mine },
        { userId: id("other_operator"), locationId: loc.other },
      ],
    });
    await db.queueEntry.createMany({
      data: [
        { id: otherEntry, locationId: loc.other, patientName: "Other clinic visitor" },
        { id: unassignedEntry, locationId: loc.unassigned, patientName: "Unassigned desk visitor" },
      ].map((entry) => ({
        ...entry,
        phoneNumber: "",
        tokenNumber: 1,
        queueDate: getLocationQueueDate("Asia/Kolkata"),
        status: "WAITING" as const,
        entryType: "WALK_IN" as const,
      })),
    });
  });

  afterAll(async () => {
    if (!db) return;
    await db.auditLog.deleteMany({ where: { OR: [{ entityId: { startsWith: run } }, { actorId: { startsWith: run } }] } });
    await db.queueEntry.deleteMany({ where: { locationId: { startsWith: run } } });
    await db.locationOperator.deleteMany({ where: { locationId: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.serviceProviderProfile.deleteMany({ where: { userId: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  beforeEach(() => {
    resetRateLimiterForTests();
    dropAfterTasks();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
  });

  const bearer = async (who: Caller) => {
    const { token } = await signAccessToken({
      sub: id(who),
      email: `${id(who)}@qm130.example`,
      role: who === "owner" ? "SERVICE_PROVIDER" : "OPERATOR",
      ...(who === "owner" ? { organizationId: orgs.mine } : {}),
    });
    return `Bearer ${token}`;
  };

  const request = async (who: Caller, method: string, path: string, body?: unknown) =>
    new Request(`http://localhost/api/v1${path}`, {
      method,
      headers: { authorization: await bearer(who), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });

  const answer = async (response: Response): Promise<Answer> => ({ status: response.status, body: await response.json() });

  /** Calls the route for `target` and for an unknown id, and expects the very same answer. */
  const expectSameAnswer = async (
    call: (id: string) => Promise<Response>,
    target: string,
    unknown: string,
    code: "LOCATION_NOT_FOUND" | "ENTRY_NOT_FOUND",
  ) => {
    const forTarget = await answer(await call(target));
    resetRateLimiterForTests();
    const forUnknown = await answer(await call(unknown));
    expect(forUnknown.status).toBe(404);
    expect(forUnknown.body).toMatchObject({ error: { code } });
    expect(forTarget).toEqual(forUnknown);
  };

  type StaffRoute = { name: string; call: (who: Caller, locationId: string) => Promise<Response> };
  const staffRoutes: StaffRoute[] = [
    { name: "GET /queue/live", call: async (who, l) => liveGet(await request(who, "GET", `/queue/live?locationId=${l}`)) },
    { name: "POST /queue/call-next", call: async (who, l) => callNextPost(await request(who, "POST", "/queue/call-next", { locationId: l })) },
    {
      name: "POST /queue/walk-in",
      call: async (who, l) => walkInPost(await request(who, "POST", "/queue/walk-in", { locationId: l, patientName: "Walk-in" })),
    },
    { name: "POST /queue/close-day", call: async (who, l) => closeDayPost(await request(who, "POST", "/queue/close-day", { locationId: l })) },
    { name: "POST /queue/reopen", call: async (who, l) => reopenPost(await request(who, "POST", "/queue/reopen", { locationId: l })) },
    { name: "GET /queue/stream", call: async (who, l) => streamGet(await request(who, "GET", `/queue/stream?locationId=${l}`)) },
  ];

  const staffTargets: Array<[Caller, keyof typeof loc]> = [
    ["owner", "other"],
    ["operator", "other"],
    ["operator", "unassigned"],
  ];

  describe.each(staffRoutes)("$name", ({ call }) => {
    it.each(staffTargets)("%s, %s location", async (who, target) => {
      await expectSameAnswer((l) => call(who, l), loc[target], UNKNOWN_LOCATION, "LOCATION_NOT_FOUND");
    });
  });

  type EntryRoute = { name: string; call: (who: Caller, entryId: string) => Promise<Response> };
  const entryRoutes: EntryRoute[] = [
    {
      name: "PATCH /queue/:id/status",
      call: async (who, e) => statusPatch(await request(who, "PATCH", `/queue/${e}/status`, { status: "IN_PROGRESS" }), params({ id: e })),
    },
    {
      name: "GET /queue/:id/notifications",
      call: async (who, e) => notificationsGet(await request(who, "GET", `/queue/${e}/notifications`), params({ id: e })),
    },
  ];

  describe.each(entryRoutes)("$name", ({ call }) => {
    it.each<Caller>(["owner", "operator"])("%s, another clinic's entry", async (who) => {
      await expectSameAnswer((e) => call(who, e), otherEntry, UNKNOWN_ENTRY, "ENTRY_NOT_FOUND");
    });

    it("operator, an entry at their own clinic's location they aren't assigned to", async () => {
      await expectSameAnswer((e) => call("operator", e), unassignedEntry, UNKNOWN_ENTRY, "ENTRY_NOT_FOUND");
    });
  });

  const ownerRoutes: StaffRoute[] = [
    { name: "GET /locations/:id/operators", call: async (who, l) => operatorsGet(await request(who, "GET", `/locations/${l}/operators`), params({ id: l })) },
    {
      name: "DELETE /locations/:id/operators/:userId",
      call: async (who, l) =>
        operatorDelete(await request(who, "DELETE", `/locations/${l}/operators/${id("other_operator")}`), params({ id: l, userId: id("other_operator") })),
    },
    {
      name: "POST /auth/invite-operator",
      call: async (who, l) =>
        inviteOperatorPost(await request(who, "POST", "/auth/invite-operator", { locationId: l, name: "New desk", email: `${run}@qm130.example` })),
    },
    { name: "PATCH /locations/:id", call: async (who, l) => locationPatch(await request(who, "PATCH", `/locations/${l}`, { name: "Taken over" }), params({ id: l })) },
    { name: "DELETE /locations/:id", call: async (who, l) => locationDelete(await request(who, "DELETE", `/locations/${l}`), params({ id: l })) },
    { name: "GET /insights", call: async (who, l) => insightsGet(await request(who, "GET", `/insights?locationId=${l}`)) },
  ];

  describe.each(ownerRoutes)("$name", ({ call }) => {
    it("owner, another clinic's location", async () => {
      await expectSameAnswer((l) => call("owner", l), loc.other, UNKNOWN_LOCATION, "LOCATION_NOT_FOUND");
    });
  });

  it("leaves the other clinic's location as it was", async () => {
    const other = await db.serviceLocation.findUniqueOrThrow({ where: { id: loc.other } });
    expect(other).toMatchObject({ name: `${run} other`, deletedAt: null, isQueueOpen: true });
    await expect(db.locationOperator.findFirst({ where: { locationId: loc.other, userId: id("other_operator") } })).resolves.toMatchObject({
      isActive: true,
    });
    await expect(db.queueEntry.findUniqueOrThrow({ where: { id: otherEntry } })).resolves.toMatchObject({ status: "WAITING" });
  });

  // QM-104: the answers are the same, but the audit row still says why an invite was refused.
  it("still audits a refused invite with its real reason", async () => {
    await db.auditLog.deleteMany({ where: { actorId: id("owner"), action: "OPERATOR_INVITE_REFUSED" } });
    const invite = async (locationId: string) =>
      inviteOperatorPost(await request("owner", "POST", "/auth/invite-operator", { locationId, name: "New desk", email: `${run}@qm130.example` }));
    await invite(loc.other);
    resetRateLimiterForTests();
    await invite(UNKNOWN_LOCATION);
    const rows = await db.auditLog.findMany({
      where: { actorId: id("owner"), action: "OPERATOR_INVITE_REFUSED" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((row) => (row.metadata as { reason: string; locationId: string }))).toEqual([
      expect.objectContaining({ reason: "FORBIDDEN", locationId: loc.other }),
      expect.objectContaining({ reason: "LOCATION_NOT_FOUND", locationId: UNKNOWN_LOCATION }),
    ]);
  });
});
