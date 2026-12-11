import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { getLocationQueueDate } from "@/lib/queue/date";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { dropAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { POST as cancelPost } from "./queue/[id]/cancel/route";
import { GET as notificationsGet } from "./queue/[id]/notifications/route";

vi.mock("@/lib/queue/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/queue/events")>()),
  publishQueueUpdate: vi.fn(),
}));

/**
 * QM-150 against a real Postgres: a visitor route answers another visitor's queue entry exactly as
 * it answers an entry id that doesn't exist: same status, code and body, after the same number of
 * queries. Otherwise any signed-in visitor could tell which entry ids exist. Runs only when
 * TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm150${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const UNKNOWN_ENTRY = id("no_such_entry");

it.runIf(!url && process.env.CI)("needs TEST_DATABASE_URL in CI", () => {
  throw new Error("TEST_DATABASE_URL is not set, so the visitor entry access database test cannot run");
});

type Answer = { status: number; body: unknown; queries: number };

describe.skipIf(!url)("another visitor's entry answers like an unknown one (QM-150)", () => {
  let db: PrismaClient;
  let queries = 0;
  const org = id("org");
  const location = id("loc");
  const othersEntry = id("entry_other_visitor");

  beforeAll(async () => {
    // Counts every query the routes make: `getPrisma` is spied to return this client (beforeEach).
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), log: [{ emit: "event", level: "query" }] });
    client.$on("query", () => {
      queries += 1;
    });
    db = client;
    await db.organization.create({ data: { id: org, name: "QM-150 Clinic", slug: org, reviewStatus: "APPROVED" } });
    await db.user.createMany({
      data: ["visitor", "other_visitor"].map((who) => ({
        id: id(who),
        name: who,
        email: `${id(who)}@qm150.example`,
        passwordHash: "x",
        role: "USER" as const,
      })),
    });
    await db.serviceLocation.create({ data: { id: location, organizationId: org, name: `${run} clinic`, timezone: "Asia/Kolkata" } });
    await db.queueEntry.create({
      data: {
        id: othersEntry,
        locationId: location,
        userId: id("other_visitor"),
        patientName: "Other visitor",
        phoneNumber: "",
        tokenNumber: 1,
        queueDate: getLocationQueueDate("Asia/Kolkata"),
        status: "WAITING",
        entryType: "ONLINE",
      },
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
    resetRateLimiterForTests();
    dropAfterTasks();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
  });

  const request = async (method: string, path: string) => {
    const { token } = await signAccessToken({ sub: id("visitor"), email: `${id("visitor")}@qm150.example`, role: "USER" });
    return new Request(`http://localhost/api/v1${path}`, { method, headers: { authorization: `Bearer ${token}` } });
  };
  const params = (value: { id: string }) => ({ params: Promise.resolve(value) });

  const answer = async (call: () => Promise<Response>): Promise<Answer> => {
    const before = queries;
    const response = await call();
    return { status: response.status, body: await response.json(), queries: queries - before };
  };

  type EntryRoute = { name: string; call: (entryId: string) => Promise<Response> };
  const entryRoutes: EntryRoute[] = [
    { name: "POST /queue/:id/cancel", call: async (e) => cancelPost(await request("POST", `/queue/${e}/cancel`), params({ id: e })) },
    {
      name: "GET /queue/:id/notifications",
      call: async (e) => notificationsGet(await request("GET", `/queue/${e}/notifications`), params({ id: e })),
    },
  ];

  it.each(entryRoutes)("$name", async ({ call }) => {
    const forOthers = await answer(() => call(othersEntry));
    resetRateLimiterForTests();
    const forUnknown = await answer(() => call(UNKNOWN_ENTRY));
    expect(forUnknown.status).toBe(404);
    // Pins the documented single query, and shows the counter actually counts.
    expect(forUnknown.queries).toBe(1);
    expect(forUnknown.body).toMatchObject({ error: { code: "ENTRY_NOT_FOUND" } });
    expect(forOthers).toEqual(forUnknown);
  });

  it("leaves the other visitor's entry as it was", async () => {
    await expect(db.queueEntry.findUniqueOrThrow({ where: { id: othersEntry } })).resolves.toMatchObject({ status: "WAITING" });
  });
});
