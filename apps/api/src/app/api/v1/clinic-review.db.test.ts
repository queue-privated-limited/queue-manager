import { PrismaPg } from "@prisma/adapter-pg";
import { MAX_ACTIVE_TICKETS } from "@qm/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { PrismaClient } from "../../../../generated/prisma/client";
import { deleteAccountData } from "@/lib/account/deleteAccount";
import { signAccessToken } from "@/lib/auth/jwt";
import { FOUNDER_LOCATION_SUBJECT } from "@/lib/email/founderReview";
import * as resend from "@/lib/email/resend";
import { listLocations } from "@/lib/locations/list";
import { dispatchCalledNotification, dispatchTurnApproachingNotifications } from "@/lib/notifications/dispatcher";
import { defaultNotificationProviders } from "@/lib/notifications/providers";
import * as prismaModule from "@/lib/prisma";
import { getLocationQueueDate } from "@/lib/queue/date";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { dropAfterTasks, runAfterTasks } from "@/test/after-response";
import { uniqueIndianMobile } from "@/test/phones";
import { testDatabaseUrl } from "@/test/testDatabase";
import { POST as inviteOperatorPost } from "./auth/invite-operator/route";
import { GET as meGet, PATCH as mePatch } from "./auth/me/route";
import { POST as registerPost } from "./auth/register/route";
import { POST as verifyEmailPost } from "./auth/verify-email/route";
import { GET as locationGet, PATCH as locationPatch } from "./locations/[id]/route";
import { GET as listGet, POST as locationsPost } from "./locations/route";
import { POST as joinPost } from "./queue/join/route";
import { GET as staffLocationsGet } from "./queue/locations/route";
import { GET as streamGet } from "./queue/stream/route";
import { POST as walkInPost } from "./queue/walk-in/route";

vi.mock("@/lib/queue/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/queue/events")>()),
  publishQueueUpdate: vi.fn(),
}));

/**
 * QM-81 against a real Postgres: a clinic waiting for review (or rejected, or suspended) is hidden
 * on every visitor path and answers exactly like an id that doesn't exist, while its own staff
 * work as usual. Runs only when TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm81${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const VISITOR_PHONE = uniqueIndianMobile();
const WALK_IN_PHONE = uniqueIndianMobile();
const UNKNOWN = id("no_such_location");

it.runIf(!url && process.env.CI)("needs TEST_DATABASE_URL in CI", () => {
  throw new Error("TEST_DATABASE_URL is not set, so the clinic review database test cannot run");
});

describe.skipIf(!url)("clinics hidden from visitors until approved (QM-81)", () => {
  let db: PrismaClient;
  /** A second client that counts its queries, for the "same number of queries" checks. */
  let counted: PrismaClient<"query">;
  let queries = 0;

  const orgs = {
    approved: id("approved"),
    pending: id("pending"),
    rejected: id("rejected"),
    suspended: id("suspended"),
    deleted: id("deleted"),
  } as const;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    counted = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), log: [{ emit: "event", level: "query" }] });
    counted.$on("query", () => {
      queries += 1;
    });

    await db.organization.createMany({
      data: [
        { id: orgs.approved, name: "QM-81 Approved", slug: orgs.approved, reviewStatus: "APPROVED" },
        // The default: a new clinic waits for review.
        { id: orgs.pending, name: "QM-81 Pending", slug: orgs.pending },
        {
          id: orgs.rejected,
          name: "QM-81 Rejected",
          slug: orgs.rejected,
          reviewStatus: "REJECTED",
          reviewReasonCode: "IMPERSONATION",
          reviewNote: "Use your own clinic's name.",
        },
        { id: orgs.suspended, name: "QM-81 Suspended", slug: orgs.suspended, reviewStatus: "SUSPENDED" },
        { id: orgs.deleted, name: "QM-81 Deleted", slug: orgs.deleted, reviewStatus: "APPROVED", deletedAt: new Date() },
      ],
    });
    await db.user.createMany({
      data: [
        { id: id("owner"), name: "Owner", email: `${id("owner")}@qm81.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
        { id: id("operator"), name: "Desk", email: `${id("operator")}@qm81.example`, passwordHash: "x", role: "OPERATOR", operatorOrganizationId: orgs.rejected },
        { id: id("visitor"), name: "Visitor", email: `${id("visitor")}@qm81.example`, passwordHash: "x", role: "USER", phone: VISITOR_PHONE },
      ],
    });
    // QM-214: joining with alerts needs a verified phone; an insert can't start verified.
    await db.user.update({ where: { id: id("visitor") }, data: { phoneVerifiedAt: new Date() } });
    await db.serviceProviderProfile.create({
      data: { userId: id("owner"), organizationId: orgs.rejected, category: "Clinic" },
    });
    // Same search word in every name, so one search shows which clinics are listed.
    await db.serviceLocation.createMany({
      data: [
        ...Object.entries(orgs).flatMap(([status, org]) => [
          { id: id(`${status}_a`), organizationId: org, name: `${run} ${status} a`, timezone: "Asia/Kolkata", notifyThreshold: 5 },
          { id: id(`${status}_b`), organizationId: org, name: `${run} ${status} b`, timezone: "Asia/Kolkata", notifyThreshold: 5 },
        ]),
        { id: id("pending_closed"), organizationId: orgs.pending, name: `${run} pending closed`, isQueueOpen: false },
      ],
    });
  });

  afterAll(async () => {
    if (!db) return;
    await db.notificationLog.deleteMany({ where: { queueEntry: { locationId: { startsWith: run } } } });
    await db.auditLog.deleteMany({ where: { OR: [{ entityId: { startsWith: run } }, { actorId: { startsWith: run } }] } });
    await db.queueEntry.deleteMany({ where: { locationId: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
    await counted.$disconnect();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
    dropAfterTasks();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
  });

  const bearer = async (who: "owner" | "operator" | "visitor") => {
    const role = who === "owner" ? "SERVICE_PROVIDER" : who === "operator" ? "OPERATOR" : "USER";
    const { token } = await signAccessToken({
      sub: id(who),
      email: `${id(who)}@qm81.example`,
      role,
      ...(who === "owner" ? { organizationId: orgs.rejected } : {}),
    });
    return `Bearer ${token}`;
  };
  const listed = async (query: string) => {
    const res = await listGet(new Request(`http://localhost/api/v1/locations?${query}`));
    expect(res.status).toBe(200);
    return ((await res.json()) as { locations: Array<{ id: string }> }).locations.map((l) => l.id);
  };
  const join = async (locationId: string, idempotencyKey = `${run}-${Math.random().toString(36).slice(2)}`) =>
    joinPost(
      new Request("http://localhost/api/v1/queue/join", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: await bearer("visitor") },
        body: JSON.stringify({ locationId, idempotencyKey, smsConsent: true }),
      }),
    );
  /** Status, headers that matter and the exact body. */
  const snapshot = async (res: Response) => ({
    status: res.status,
    contentType: res.headers.get("content-type"),
    body: await res.text(),
  });

  describe("GET /locations", () => {
    it("lists approved clinics only, in plain lists, search, openOnly and organizationId=", async () => {
      const visible = [id("approved_a"), id("approved_b")];
      expect(await listed(`q=${run}`)).toEqual(visible);
      expect(await listed(`q=${run}&openOnly=true`)).toEqual(visible);
      for (const org of Object.values(orgs)) {
        expect(await listed(`q=${run}&organizationId=${org}`)).toEqual(org === orgs.approved ? visible : []);
      }
    });

    it("filters before the page limit, so a page is never short of approved rows", async () => {
      // "approved" sorts first, then deleted, pending, rejected, suspended: a filter applied after
      // the limit would leave a 1-row page with hasMore true.
      const page = await listLocations(db, { q: [run], limit: 1, openOnly: false, audience: "visitor" });
      expect(page.locations.map((l) => l.id)).toEqual([id("approved_a")]);
      expect(page.hasMore).toBe(true);
      const next = await listGet(new Request(`http://localhost/api/v1/locations?q=${run}&limit=1&cursor=${page.nextCursor}`));
      const body = (await next.json()) as { locations: Array<{ id: string }>; hasMore: boolean };
      expect(body.locations.map((l) => l.id)).toEqual([id("approved_b")]);
      expect(body.hasMore).toBe(false);
    });

    it("still lists the owner's own clinic for mine=true while it is under review", async () => {
      const res = await listGet(
        new Request(`http://localhost/api/v1/locations?mine=true`, { headers: { Authorization: await bearer("owner") } }),
      );
      const body = (await res.json()) as { locations: Array<{ id: string }> };
      expect(body.locations.map((l) => l.id)).toEqual([id("rejected_a"), id("rejected_b")]);
    });
  });

  describe("GET /locations/:id", () => {
    it("answers for a clinic that isn't approved exactly as for an unknown id", async () => {
      const get = (locationId: string) =>
        locationGet(new Request(`http://localhost/api/v1/locations/${locationId}`), { params: Promise.resolve({ id: locationId }) });
      const unknown = await snapshot(await get(UNKNOWN));
      expect(unknown.status).toBe(404);
      for (const status of ["pending", "rejected", "suspended", "deleted"]) {
        expect(await snapshot(await get(id(`${status}_a`))), status).toEqual(unknown);
      }
      expect((await get(id("approved_a"))).status).toBe(200);
    });
  });

  describe("POST /queue/join", () => {
    it("answers a clinic that isn't approved exactly like an unknown id, open or closed, with the same number of queries", async () => {
      vi.spyOn(prismaModule, "getPrisma").mockReturnValue(counted);
      queries = 0;
      const unknown = await snapshot(await join(UNKNOWN));
      const unknownQueries = queries;
      expect(unknown.status).toBe(404);
      for (const locationId of [id("pending_a"), id("pending_closed"), id("rejected_a"), id("suspended_a"), id("deleted_a")]) {
        queries = 0;
        expect(await snapshot(await join(locationId)), locationId).toEqual(unknown);
        expect(queries, locationId).toBe(unknownQueries);
      }
      expect(await db.queueEntry.count({ where: { locationId: { startsWith: run } } })).toBe(0);
    });

    it("refuses a replay of a join made before the clinic was suspended, like an unknown id", async () => {
      const key = `${run}-replay-key`;
      const first = await join(id("approved_b"), key);
      expect(first.status).toBe(201);
      await db.organization.update({ where: { id: orgs.approved }, data: { reviewStatus: "SUSPENDED" } });
      try {
        vi.spyOn(prismaModule, "getPrisma").mockReturnValue(counted);
        queries = 0;
        const unknown = await snapshot(await join(UNKNOWN, `${run}-other-key`));
        const unknownQueries = queries;
        queries = 0;
        expect(await snapshot(await join(id("approved_b"), key))).toEqual(unknown);
        expect(queries).toBe(unknownQueries);
      } finally {
        await db.organization.update({ where: { id: orgs.approved }, data: { reviewStatus: "APPROVED" } });
        await db.queueEntry.deleteMany({ where: { locationId: id("approved_b") } });
      }
    });

    // QM-74's cap must not become an oracle: a visitor at the cap gets the unknown-id answer for a
    // hidden clinic, not 409 ACTIVE_TICKET_LIMIT, so the order of the checks can't leak it.
    it("answers a visitor at the active-ticket cap like an unknown id for a hidden clinic, with the same number of queries", async () => {
      const queueDate = getLocationQueueDate("Asia/Kolkata");
      await db.queueEntry.createMany({
        data: Array.from({ length: MAX_ACTIVE_TICKETS }, (_, i) => ({
          id: id(`cap_${i}`),
          locationId: id("approved_a"),
          userId: id("visitor"),
          patientName: "Visitor",
          phoneNumber: VISITOR_PHONE,
          tokenNumber: 900 + i,
          queueDate,
        })),
      });
      try {
        // The cap is in force: an approved clinic refuses the join.
        const refused = await join(id("approved_b"));
        expect(refused.status).toBe(409);
        expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("ACTIVE_TICKET_LIMIT");

        vi.spyOn(prismaModule, "getPrisma").mockReturnValue(counted);
        queries = 0;
        const unknown = await snapshot(await join(UNKNOWN));
        const unknownQueries = queries;
        expect(unknown.status).toBe(404);
        for (const locationId of [id("pending_a"), id("pending_closed"), id("rejected_a"), id("suspended_a")]) {
          queries = 0;
          expect(await snapshot(await join(locationId)), locationId).toEqual(unknown);
          expect(queries, locationId).toBe(unknownQueries);
        }
      } finally {
        await db.queueEntry.deleteMany({ where: { id: { startsWith: id("cap_") } } });
      }
    });

    it("lets a visitor join an approved clinic, and the clinic becomes joinable the moment it is approved", async () => {
      expect((await join(id("pending_b"))).status).toBe(404);
      await db.organization.update({ where: { id: orgs.pending }, data: { reviewStatus: "APPROVED" } });
      try {
        expect((await join(id("pending_b"))).status).toBe(201);
        expect(await listed(`q=${run} pending`)).toEqual([id("pending_a"), id("pending_b"), id("pending_closed")]);
      } finally {
        await db.organization.update({ where: { id: orgs.pending }, data: { reviewStatus: "PENDING" } });
        await db.queueEntry.deleteMany({ where: { locationId: id("pending_b") } });
      }
    });
  });

  describe("staff of a clinic under review", () => {
    it("can add walk-ins and see their locations", async () => {
      const res = await walkInPost(
        new Request("http://localhost/api/v1/queue/walk-in", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: await bearer("owner") },
          body: JSON.stringify({ locationId: id("rejected_a"), patientName: "Walk-in" }),
        }),
      );
      expect(res.status).toBe(201);
      const mine = await staffLocationsGet(
        new Request("http://localhost/api/v1/queue/locations", { headers: { Authorization: await bearer("owner") } }),
      );
      const body = (await mine.json()) as { locations: Array<{ id: string }> };
      expect(body.locations.map((l) => l.id)).toEqual([id("rejected_a"), id("rejected_b")]);
      await db.queueEntry.deleteMany({ where: { locationId: id("rejected_a") } });
    });
  });

  describe("GET /queue/stream (visitor)", () => {
    const stream = async (...locationIds: string[]) => {
      const query = locationIds.map((l) => `locationId=${l}`).join("&");
      const controller = new AbortController();
      const res = await streamGet(
        new Request(`http://localhost/api/v1/queue/stream?${query}`, {
          headers: { Authorization: await bearer("visitor") },
          signal: controller.signal,
        }),
      );
      return { res, controller };
    };

    it("answers a stream of only hidden clinics exactly like an unknown id", async () => {
      const unknown = await snapshot((await stream(UNKNOWN)).res);
      expect(unknown.status).toBe(404);
      expect(await snapshot((await stream(id("pending_a"), id("suspended_a"))).res)).toEqual(unknown);
    });

    it("drops a hidden clinic from a mixed stream, like a missing one", async () => {
      const { res, controller } = await stream(id("pending_a"), id("approved_a"));
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      const opening = new TextDecoder().decode((await reader.read()).value);
      expect(opening).toContain(`"locationIds":["${id("approved_a")}"]`);
      controller.abort();
      await reader.cancel();
    });
  });

  describe("alerts", () => {
    it("sends nothing and logs nothing for a clinic that isn't approved", async () => {
      const queueDate = getLocationQueueDate("Asia/Kolkata");
      await db.queueEntry.create({
        data: {
          id: id("ticket"),
          locationId: id("suspended_a"),
          userId: id("visitor"),
          patientName: "Visitor",
          phoneNumber: VISITOR_PHONE,
          smsConsent: true,
          tokenNumber: 1,
          queueDate,
          status: "IN_PROGRESS",
          calledAt: new Date(),
        },
      });
      await db.queueEntry.create({
        data: { id: id("ticket2"), locationId: id("suspended_a"), userId: null, patientName: "Second", phoneNumber: "+919822222222", smsConsent: true, tokenNumber: 2, queueDate },
      });
      const sms = vi.spyOn(defaultNotificationProviders, "sendSms");
      const push = vi.spyOn(defaultNotificationProviders, "sendPush");
      const whatsApp = vi.spyOn(defaultNotificationProviders, "sendWhatsApp");

      const approaching = await dispatchTurnApproachingNotifications(db, id("suspended_a"), queueDate);
      const entry = await db.queueEntry.findUniqueOrThrow({ where: { id: id("ticket") } });
      const called = await dispatchCalledNotification(db, entry.id, entry.calledAt!);

      expect(approaching.notifiedCount).toBe(0);
      expect(called.channels).toEqual([]);
      expect(sms).not.toHaveBeenCalled();
      expect(push).not.toHaveBeenCalled();
      expect(whatsApp).not.toHaveBeenCalled();
      expect(await db.notificationLog.count({ where: { queueEntryId: { in: [id("ticket"), id("ticket2")] } } })).toBe(0);
      expect((await db.queueEntry.findUniqueOrThrow({ where: { id: id("ticket2") } })).status).toBe("WAITING");
      await db.queueEntry.deleteMany({ where: { id: { in: [id("ticket"), id("ticket2")] } } });
    });

    // QM-133: the desk's consent switch stays enabled under review, so the consent must be kept and
    // used once the clinic is approved. QM-215: it is used only after a desk code, which a clinic
    // under review can't ask for (walk-in-phone-code.db.test.ts).
    it("keeps a walk-in's consent under review, and once approved texts it after its desk code (QM-215)", async () => {
      vi.stubEnv("TWILIO_ACCOUNT_SID", "AC81");
      vi.stubEnv("TWILIO_API_KEY_SID", "SK81");
      vi.stubEnv("TWILIO_API_KEY_SECRET", "key-secret");
      vi.stubEnv("TWILIO_VERIFY_SERVICE_SID", "VA81");
      const ok = { ok: true, providerMessageId: "sent" };
      const sms = vi.spyOn(defaultNotificationProviders, "sendSms").mockResolvedValue(ok);
      const whatsApp = vi.spyOn(defaultNotificationProviders, "sendWhatsApp").mockResolvedValue(ok);
      try {
        const res = await walkInPost(
          new Request("http://localhost/api/v1/queue/walk-in", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: await bearer("owner") },
            body: JSON.stringify({ locationId: id("rejected_a"), patientName: "Walk-in", phoneNumber: WALK_IN_PHONE, smsConsent: true }),
          }),
        );
        expect(res.status).toBe(201);
        const { entry } = (await res.json()) as { entry: { id: string } };
        await runAfterTasks();

        const held = await db.queueEntry.findUniqueOrThrow({ where: { id: entry.id } });
        expect(held).toMatchObject({ smsConsent: true, phoneVerifiedAt: null, status: "WAITING", notifiedAt: null });
        expect(sms).not.toHaveBeenCalled();
        expect(whatsApp).not.toHaveBeenCalled();

        // Approved, and the visitor read back the code: the next dispatch (any later queue change)
        // claims the ticket and texts it once.
        await db.organization.update({ where: { id: orgs.rejected }, data: { reviewStatus: "APPROVED" } });
        await db.queueEntry.update({ where: { id: entry.id }, data: { phoneVerifiedAt: new Date() } });
        const approaching = await dispatchTurnApproachingNotifications(db, id("rejected_a"), held.queueDate);
        expect(approaching.entryIds).toEqual([entry.id]);
        expect(sms).toHaveBeenCalledTimes(1);
        expect(sms.mock.calls[0]![0].phoneNumber).toBe(WALK_IN_PHONE);
        expect(whatsApp).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
        const tickets = await db.queueEntry.findMany({ where: { locationId: id("rejected_a") }, select: { id: true } });
        await db.auditLog.deleteMany({ where: { entityId: { in: tickets.map((t) => t.id) } } });
        await db.organization.update({ where: { id: orgs.rejected }, data: { reviewStatus: "REJECTED" } });
        await db.notificationLog.deleteMany({ where: { queueEntry: { locationId: id("rejected_a") } } });
        await db.queueEntry.deleteMany({ where: { locationId: id("rejected_a") } });
      }
    });
  });

  describe("location changes", () => {
    const ownerOf = async (org: string) => {
      const { token } = await signAccessToken({ sub: id("owner"), email: `${id("owner")}@qm81.example`, role: "SERVICE_PROVIDER", organizationId: org });
      return `Bearer ${token}`;
    };
    const founderEmails = () => send.mock.calls.filter(([message]) => message.to === "founder@example.com").map(([m]) => m);
    let send: MockInstance<typeof resend.sendEmail>;

    beforeEach(() => {
      process.env.FOUNDER_REVIEW_EMAIL = "founder@example.com";
      send = vi.spyOn(resend, "sendEmail").mockResolvedValue({ ok: true, id: "em" });
      vi.spyOn(console, "info").mockImplementation(() => {});
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterAll(() => {
      delete process.env.FOUNDER_REVIEW_EMAIL;
    });

    it("in an approved clinic: a new location, or a change to its name or address, emails the founder and is audited", async () => {
      const auth = await ownerOf(orgs.approved);
      const created = await locationsPost(
        new Request("http://localhost/api/v1/locations", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: auth },
          body: JSON.stringify({ name: `${run} new <b>branch</b>` }),
        }),
      );
      expect(created.status).toBe(201);
      const newId = ((await created.json()) as { location: { id: string } }).location.id;
      expect(founderEmails()).toHaveLength(0);
      await runAfterTasks();
      expect(founderEmails()).toHaveLength(1);
      expect(founderEmails()[0]!.subject).toBe(FOUNDER_LOCATION_SUBJECT);
      expect(founderEmails()[0]!.html).toContain("new &lt;b&gt;branch&lt;/b&gt;");
      expect((await db.auditLog.findFirstOrThrow({ where: { entityId: newId, action: "LOCATION_CREATED" } })).metadata).toEqual({
        name: `${run} new <b>branch</b>`,
        address: null,
        timezone: "Asia/Kolkata",
        organizationId: orgs.approved,
      });

      const renamed = await locationPatch(
        new Request(`http://localhost/api/v1/locations/${newId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: auth },
          body: JSON.stringify({ name: `${run} Apollo Clinic` }),
        }),
        { params: Promise.resolve({ id: newId }) },
      );
      expect(renamed.status).toBe(200);
      await runAfterTasks();
      expect(founderEmails()).toHaveLength(2);
      expect(founderEmails()[1]!.text).toContain(`name: ${run} new <b>branch</b> -> ${run} Apollo Clinic`);
      const audit = await db.auditLog.findMany({ where: { entityId: newId, action: "LOCATION_RENAMED" } });
      expect(audit.map((a) => a.metadata)).toEqual([
        { organizationId: orgs.approved, field: "name", from: `${run} new <b>branch</b>`, to: `${run} Apollo Clinic` },
      ]);

      // Security review: keeping the name and changing the address is monitored the same way.
      const moved = await locationPatch(
        new Request(`http://localhost/api/v1/locations/${newId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: auth },
          body: JSON.stringify({ name: `${run} Apollo Clinic`, address: "Greams Road, <Chennai>" }),
        }),
        { params: Promise.resolve({ id: newId }) },
      );
      expect(moved.status).toBe(200);
      await runAfterTasks();
      expect(founderEmails()).toHaveLength(3);
      expect(founderEmails()[2]!.html).toContain("address: (none) -&gt; Greams Road, &lt;Chennai&gt;");
      expect(founderEmails()[2]!.text).not.toMatch(/^name:/m);
      const addressRows = await db.auditLog.findMany({ where: { entityId: newId, action: "LOCATION_ADDRESS_CHANGED" } });
      expect(addressRows.map((a) => a.metadata)).toEqual([
        { organizationId: orgs.approved, field: "address", from: null, to: "Greams Road, <Chennai>" },
      ]);

      // A time-zone change alone is monitored too: it changes the hours visitors see. This is the
      // clinic's fourth change this hour, past its cap of 3 founder emails (tested on its own in
      // founderReview.test.ts), so the limiter is reset to check the email itself.
      resetRateLimiterForTests();
      const rezoned = await locationPatch(
        new Request(`http://localhost/api/v1/locations/${newId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: auth },
          body: JSON.stringify({ timezone: "Asia/Dubai" }),
        }),
        { params: Promise.resolve({ id: newId }) },
      );
      expect(rezoned.status).toBe(200);
      await runAfterTasks();
      expect(founderEmails()).toHaveLength(4);
      expect(founderEmails()[3]!.text).toContain("timezone: Asia/Kolkata -> Asia/Dubai");
      expect(founderEmails()[3]!.text).not.toMatch(/^(name|address):/m);
      const zoneRows = await db.auditLog.findMany({ where: { entityId: newId, action: "LOCATION_TIMEZONE_CHANGED" } });
      expect(zoneRows.map((a) => a.metadata)).toEqual([
        { organizationId: orgs.approved, field: "timezone", from: "Asia/Kolkata", to: "Asia/Dubai" },
      ]);

      // Saving the same values again, or switching the queue, is not a monitored change.
      await locationPatch(
        new Request(`http://localhost/api/v1/locations/${newId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: auth },
          body: JSON.stringify({ name: `${run} Apollo Clinic`, address: "Greams Road, <Chennai>", isQueueOpen: false }),
        }),
        { params: Promise.resolve({ id: newId }) },
      );
      await runAfterTasks();
      expect(founderEmails()).toHaveLength(4);
      expect(await db.auditLog.count({ where: { entityId: newId, action: "LOCATION_RENAMED" } })).toBe(1);
      await db.auditLog.deleteMany({ where: { entityId: newId } });
      await db.serviceLocation.delete({ where: { id: newId } });
    });

    it("in a clinic under review: no founder email for a new location (the founder reviews the clinic as a whole)", async () => {
      const created = await locationsPost(
        new Request("http://localhost/api/v1/locations", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: await ownerOf(orgs.pending) },
          body: JSON.stringify({ name: `${run} pending new` }),
        }),
      );
      expect(created.status).toBe(201);
      await runAfterTasks();
      expect(founderEmails()).toHaveLength(0);
      const newId = ((await created.json()) as { location: { id: string } }).location.id;
      await db.auditLog.deleteMany({ where: { entityId: newId } });
      await db.serviceLocation.delete({ where: { id: newId } });
    });
  });

  describe("operator invites from a clinic under review", () => {
    it("are capped at 5 emailed invites a day; an approved clinic's are not", async () => {
      process.env.WEB_APP_URL = "https://app.example.com";
      vi.spyOn(resend, "sendEmail").mockResolvedValue({ ok: true, id: "em" });
      const invite = async (n: number, locationId: string) =>
        inviteOperatorPost(
          new Request("http://localhost/api/v1/auth/invite-operator", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: await bearer("owner") },
            body: JSON.stringify({ locationId, name: `Desk ${n}`, email: `${run}-desk${n}@qm81.example` }),
          }),
        );
      try {
        const statuses: number[] = [];
        for (let n = 0; n < 6; n += 1) statuses.push((await invite(n, id("rejected_a"))).status);
        expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
        const refusal = await db.auditLog.findFirst({
          where: { actorId: id("owner"), metadata: { path: ["reason"], equals: "RATE_LIMITED_UNREVIEWED_CLINIC" } },
        });
        expect(refusal).not.toBeNull();

        // Once approved, the clinic's invites have only the usual caps.
        await db.organization.update({ where: { id: orgs.rejected }, data: { reviewStatus: "APPROVED" } });
        expect((await invite(6, id("rejected_a"))).status).toBe(201);
      } finally {
        await db.organization.update({ where: { id: orgs.rejected }, data: { reviewStatus: "REJECTED" } });
        delete process.env.WEB_APP_URL;
        await db.user.deleteMany({ where: { email: { startsWith: `${run}-desk` } } });
      }
    });
  });

  // Code review of QM-81 (acceptance criterion): no request can set a clinic's review fields.
  describe("review fields sent in requests", () => {
    const REVIEW_FIELDS = {
      reviewStatus: "APPROVED",
      reviewedAt: "2026-12-01T00:00:00.000Z",
      reviewReasonCode: "OTHER",
      reviewNote: "Approved by myself",
    };
    const NOT_REVIEWED = { reviewStatus: "PENDING", reviewedAt: null, reviewReasonCode: null, reviewNote: null };
    const reviewOf = (org: string) =>
      db.organization.findUniqueOrThrow({
        where: { id: org },
        select: { reviewStatus: true, reviewedAt: true, reviewReasonCode: true, reviewNote: true },
      });

    it("are ignored at sign-up and its confirmation: the new clinic waits for review", async () => {
      process.env.WEB_APP_URL = "https://app.example.com";
      const send = vi.spyOn(resend, "sendEmail").mockResolvedValue({ ok: true, id: "em" });
      vi.spyOn(console, "info").mockImplementation(() => {});
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const email = `${id("signup")}@qm81.example`;
      const password = "MyOwnPassword1";
      const registered = await registerPost(
        new Request("http://localhost/api/v1/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.81" },
          body: JSON.stringify({
            name: "Self Approver",
            email,
            password,
            role: "SERVICE_PROVIDER",
            organizationName: `${run} Self Approved`,
            category: "Clinic",
            ...REVIEW_FIELDS,
            organization: REVIEW_FIELDS,
          }),
        }),
      );
      expect(registered.status).toBe(202);
      await vi.waitFor(() => expect(send).toHaveBeenCalled());
      const token = decodeURIComponent(/token=([^\s"&]+)/.exec(send.mock.calls[0]![0].text)![1]!);

      const confirmed = await verifyEmailPost(
        new Request("http://localhost/api/v1/auth/verify-email", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, password, ...REVIEW_FIELDS }),
        }),
      );
      expect(confirmed.status).toBe(200);
      const profile = await db.serviceProviderProfile.findFirstOrThrow({ where: { user: { email } } });
      try {
        expect(await reviewOf(profile.organizationId)).toEqual(NOT_REVIEWED);
      } finally {
        await db.auditLog.deleteMany({ where: { OR: [{ actorId: profile.userId }, { entityId: profile.userId }] } });
        await db.user.delete({ where: { id: profile.userId } });
        await db.organization.delete({ where: { id: profile.organizationId } });
        await db.pendingSignup.deleteMany({ where: { email } });
      }
    });

    it("are ignored by POST /locations, PATCH /locations/:id and PATCH /auth/me", async () => {
      const { token } = await signAccessToken({
        sub: id("owner"),
        email: `${id("owner")}@qm81.example`,
        role: "SERVICE_PROVIDER",
        organizationId: orgs.pending,
      });
      const auth = `Bearer ${token}`;
      const created = await locationsPost(
        new Request("http://localhost/api/v1/locations", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: auth },
          body: JSON.stringify({ name: `${run} self approved`, ...REVIEW_FIELDS, organization: REVIEW_FIELDS }),
        }),
      );
      expect(created.status).toBe(201);
      const newId = ((await created.json()) as { location: { id: string } }).location.id;
      const patched = await locationPatch(
        new Request(`http://localhost/api/v1/locations/${newId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: auth },
          body: JSON.stringify({ name: `${run} self approved 2`, ...REVIEW_FIELDS, organization: REVIEW_FIELDS }),
        }),
        { params: Promise.resolve({ id: newId }) },
      );
      expect(patched.status).toBe(200);
      const profile = await mePatch(
        new Request("http://localhost/api/v1/auth/me", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: await bearer("owner") },
          body: JSON.stringify({ phone: "+919822222222", ...REVIEW_FIELDS, organization: REVIEW_FIELDS }),
        }),
      );
      expect(profile.status).toBe(200);

      expect(await reviewOf(orgs.pending)).toEqual(NOT_REVIEWED);
      // The owner's own clinic (rejected, with the founder's note) is unchanged too.
      expect(await reviewOf(orgs.rejected)).toMatchObject({
        reviewStatus: "REJECTED",
        reviewReasonCode: "IMPERSONATION",
        reviewNote: "Use your own clinic's name.",
      });
      await db.auditLog.deleteMany({ where: { entityId: newId } });
      await db.serviceLocation.delete({ where: { id: newId } });
    });
  });

  describe("GET /auth/me", () => {
    const me = async (who: "owner" | "operator" | "visitor") => {
      const res = await meGet(new Request("http://localhost/api/v1/auth/me", { headers: { Authorization: await bearer(who) } }));
      return ((await res.json()) as { user: Record<string, unknown> }).user;
    };

    it("tells the owner the review status, reason and note", async () => {
      expect(await me("owner")).toMatchObject({
        organizationReviewStatus: "REJECTED",
        reviewReasonCode: "IMPERSONATION",
        reviewNote: "Use your own clinic's name.",
      });
    });

    it("tells an operator the status only, and a visitor nothing", async () => {
      const operator = await me("operator");
      expect(operator.organizationReviewStatus).toBe("REJECTED");
      expect(operator).not.toHaveProperty("reviewReasonCode");
      expect(operator).not.toHaveProperty("reviewNote");
      const visitor = await me("visitor");
      expect(visitor.organizationReviewStatus).toBeNull();
      expect(visitor).not.toHaveProperty("reviewNote");
    });
  });

  describe("account deletion", () => {
    it("clears the founder's note to the owner, and keeps the clinic's review status", async () => {
      await db.user.create({
        data: { id: id("owner2"), name: "Owner 2", email: `${id("owner2")}@qm81.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
      });
      await db.serviceProviderProfile.create({ data: { userId: id("owner2"), organizationId: orgs.suspended, category: "Clinic" } });
      await db.organization.update({ where: { id: orgs.suspended }, data: { reviewReasonCode: "OTHER", reviewNote: "A note for the owner." } });

      await db.$transaction((tx) => deleteAccountData(tx, id("owner2")));

      expect(await db.organization.findUniqueOrThrow({ where: { id: orgs.suspended } })).toMatchObject({
        reviewNote: null,
        reviewStatus: "SUSPENDED",
        reviewReasonCode: "OTHER",
      });
      // Another clinic's note is untouched.
      expect((await db.organization.findUniqueOrThrow({ where: { id: orgs.rejected } })).reviewNote).toBe("Use your own clinic's name.");
    });
  });
});
