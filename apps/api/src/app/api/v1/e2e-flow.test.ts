import { beforeEach, describe, expect, it, vi } from "vitest";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { runAfterTasks } from "@/test/after-response";
import * as resendModule from "@/lib/email/resend";
import { POST as loginPost } from "./auth/login/route";
import { POST as registerPost } from "./auth/register/route";
import { POST as verifyEmailPost } from "./auth/verify-email/route";
import { POST as inviteOperatorPost } from "./auth/invite-operator/route";
import { GET as insightsGet } from "./insights/route";
import { POST as locationsPost } from "./locations/route";
import { GET as notificationsGet } from "./queue/[id]/notifications/route";
import { PATCH as statusPatch } from "./queue/[id]/status/route";
import { POST as callNextPost } from "./queue/call-next/route";
import { POST as closeDayPost } from "./queue/close-day/route";
import { POST as reopenPost } from "./queue/reopen/route";
import { POST as joinPost } from "./queue/join/route";
import { GET as liveGet } from "./queue/live/route";
import { GET as myGet } from "./queue/my/route";
import { POST as walkInPost } from "./queue/walk-in/route";

// Day-close expiry (QM-62) has its own tests (lib/queue/expire.test.ts); stub it here.
vi.mock("@/lib/queue/expire", () => ({
  expireStaleEntries: vi.fn(async () => ({ expired: 0 })),
  expireLocationEntries: vi.fn(async () => ({ expired: 0 })),
}));

function createInMemoryPrisma() {
  let idSeq = 1;
  const nextId = (prefix: string) => `${prefix}_${idSeq++}`;

  const orgs: Array<{ id: string; name: string; slug: string; reviewStatus?: string }> = [];
  const users: Array<{
    id: string;
    name: string;
    email: string;
    passwordHash: string;
    phone: string | null;
    role: "USER" | "OPERATOR" | "SERVICE_PROVIDER";
    deletedAt: Date | null;
  }> = [];
  const profiles: Array<{ id: string; userId: string; organizationId: string }> = [];
  const locations: Array<{
    id: string;
    organizationId: string;
    name: string;
    address: string | null;
    timezone: string;
    isQueueOpen: boolean;
    closedOn: Date | null;
    notifyThreshold: number;
    createdAt: Date;
    deletedAt: Date | null;
  }> = [];
  const operators: Array<{
    id: string;
    locationId: string;
    userId: string;
    isActive: boolean;
  }> = [];
  const entries: Array<{
    id: string;
    locationId: string;
    userId: string | null;
    patientName: string;
    gender: "MALE" | "FEMALE" | "OTHER" | null;
    age: number | null;
    phoneNumber: string;
    smsConsent: boolean;
    idempotencyKey: string | null;
    tokenNumber: number;
    queueDate: Date;
    entryType: "ONLINE" | "WALK_IN";
    status: "WAITING" | "NOTIFIED" | "IN_PROGRESS" | "COMPLETED" | "NO_SHOW" | "CANCELLED";
    notes: string | null;
    notifiedAt: Date | null;
    completedAt: Date | null;
    createdAt: Date;
    updatedAt: Date; // Prisma @updatedAt: set on create and every update
  }> = [];
  const notificationLogs: Array<{
    id: string;
    queueEntryId: string;
    channel: "PUSH" | "SMS" | "WHATSAPP";
    status: "PENDING" | "SENT" | "FAILED";
    providerMessageId: string | null;
    errorMessage: string | null;
    createdAt: Date;
  }> = [];
  const auditLogs: Array<{ id: string; action: string; entityId: string }> = [];
  // QM-112: sign-ups waiting for their confirmation link.
  const pendingSignups: Array<{ id: string; email: string; tokenHash: string; expiresAt: Date; usedAt: Date | null; [key: string]: unknown }> = [];

  // Stands in for the Insights aggregate; the SQL itself runs against Postgres in
  // insights/route.db.test.ts.
  const count = (match: (e: (typeof entries)[number]) => boolean) => entries.filter(match).length;
  const insightTotals = () => ({
    totalEntries: entries.length,
    totalServed: count((e) => e.status === "COMPLETED"),
    walkInCount: count((e) => e.entryType === "WALK_IN"),
    onlineCount: count((e) => e.entryType === "ONLINE"),
    noShowCount: count((e) => e.status === "NO_SHOW"),
    cancelledCount: count((e) => e.status === "CANCELLED"),
    expiredCount: 0,
    activeCount: count((e) => ["WAITING", "NOTIFIED", "IN_PROGRESS"].includes(e.status)),
    timedVisits: 0,
    waitSeconds: 0,
    serviceSeconds: 0,
  });

  const db = {
    // Row-lock queries get the locations back, with their clinic's review columns (QM-81).
    $queryRaw: vi.fn().mockImplementation(async (sql: TemplateStringsArray) =>
      sql.join("").includes('FROM "QueueEntry"')
        ? [insightTotals()]
        : locations.map((l) => {
            const org = orgs.find((o) => o.id === l.organizationId);
            return { ...l, organizationDeletedAt: null, reviewStatus: org?.reviewStatus ?? "PENDING" };
          }),
    ),
    organization: {
      findUnique: vi.fn(async ({ where }) =>
        orgs.find((o) => o.slug === where.slug || o.id === where.id) ?? null,
      ),
      create: vi.fn(async ({ data }) => {
        const org = { id: nextId("org"), ...data };
        orgs.push(org);
        return org;
      }),
    },
    user: {
      findUnique: vi.fn(async ({ where, include }) => {
        const user = users.find((u) => u.email === where.email || u.id === where.id);
        if (!user) return null;
        // Sign-in reads the provider's organization through the profile.
        return include?.serviceProfile ? { ...user, serviceProfile: profiles.find((p) => p.userId === user.id) ?? null } : user;
      }),
      create: vi.fn(async ({ data }) => {
        const u = {
          id: nextId("usr"),
          phone: null,
          deletedAt: null,
          ...data,
        };
        users.push(u);
        return u;
      }),
    },
    serviceProviderProfile: {
      create: vi.fn(async ({ data }) => {
        const p = { id: nextId("sp"), ...data };
        profiles.push(p);
        return p;
      }),
    },
    refreshToken: {
      create: vi.fn(async () => ({ id: nextId("rt") })),
    },
    // QM-67: an invite retires earlier set-password links and stores a new one.
    passwordResetToken: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async () => ({ id: nextId("prt") })),
    },
    serviceLocation: {
      findUnique: vi.fn(async ({ where }) =>
        locations.find((l) => l.id === where.id) ?? null,
      ),
      findFirst: vi.fn(async ({ where }) =>
        locations.find(
          (l) =>
            l.id === where.id &&
            (where.deletedAt === undefined || l.deletedAt === where.deletedAt) &&
            // The visitor filter (QM-81): the clinic's review status.
            (where.organization?.reviewStatus === undefined ||
              orgs.find((o) => o.id === l.organizationId)?.reviewStatus === where.organization.reviewStatus),
        ) ?? null,
      ),
      update: vi.fn(async ({ where, data }) => {
        const loc = locations.find((l) => l.id === where.id)!;
        Object.assign(loc, data);
        return loc;
      }),
      create: vi.fn(async ({ data }) => {
        const loc = {
          id: nextId("loc"),
          address: null,
          createdAt: new Date(),
          deletedAt: null,
          closedOn: null,
          ...data,
        };
        locations.push(loc);
        return loc;
      }),
    },
    locationOperator: {
      findFirst: vi.fn(async ({ where }) =>
        operators.find(
          (op) =>
            op.locationId === where.locationId &&
            op.userId === where.userId &&
            op.isActive === where.isActive,
        ) ?? null,
      ),
      create: vi.fn(async ({ data }) => {
        const op = { id: nextId("op"), ...data };
        operators.push(op);
        return op;
      }),
      upsert: vi.fn(async ({ where, create, update }) => {
        const existing = operators.find(
          (op) =>
            op.locationId === where.locationId_userId.locationId &&
            op.userId === where.locationId_userId.userId,
        );
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const op = { id: nextId("op"), ...create };
        operators.push(op);
        return op;
      }),
    },
    queueEntry: {
      findUnique: vi.fn(async ({ where }) => {
        const found = entries.find(
          (e) =>
            (where.id && e.id === where.id) ||
            (where.idempotencyKey && e.idempotencyKey === where.idempotencyKey),
        );
        if (!found) return null;
        const location = locations.find((l) => l.id === found.locationId);
        return {
          ...found,
          location: {
            name: location?.name ?? "Clinic",
            organization: {
              deletedAt: null,
              reviewStatus: orgs.find((o) => o.id === location?.organizationId)?.reviewStatus ?? "PENDING",
            },
          },
        };
      }),
      // The queue lifecycle (QM-188) re-reads the row it just claimed, which must exist.
      findUniqueOrThrow: vi.fn(async (args) => {
        const found = await db.queueEntry.findUnique(args);
        if (!found) throw new Error("No QueueEntry found");
        return found;
      }),
      findFirst: vi.fn(async ({ where }) => {
        const filtered = entries
          .filter((e) => {
            if (where.locationId && e.locationId !== where.locationId) return false;
            if (where.userId && e.userId !== where.userId) return false;
            if (where.phoneNumber !== undefined && e.phoneNumber !== where.phoneNumber) return false;
            if (where.status?.in && !where.status.in.includes(e.status)) return false;
            return true;
          })
          .sort((a, b) => a.tokenNumber - b.tokenNumber);
        return filtered[0] ?? null;
      }),
      findMany: vi.fn(async ({ where }) => {
        return entries
          .filter((e) => {
            if (where.locationId && e.locationId !== where.locationId) return false;
            if (where.userId && e.userId !== where.userId) return false;
            if (where.status?.in && !where.status.in.includes(e.status)) return false;
            return true;
          })
          .sort((a, b) => a.tokenNumber - b.tokenNumber)
          .map((e) => ({
            ...e,
            location: {
              name: locations.find((l) => l.id === e.locationId)?.name ?? "Clinic",
            },
          }));
      }),
      aggregate: vi.fn(async ({ where }) => {
        const matching = entries.filter((e) => e.locationId === where.locationId);
        const max = matching.reduce((acc, e) => Math.max(acc, e.tokenNumber), 0);
        return { _max: { tokenNumber: max || null } };
      }),
      count: vi.fn(async ({ where }) => {
        return entries.filter((e) => {
          if (where.locationId && e.locationId !== where.locationId) return false;
          if (where.status?.in && !where.status.in.includes(e.status)) return false;
          if (where.tokenNumber?.lt !== undefined && !(e.tokenNumber < where.tokenNumber.lt)) {
            return false;
          }
          return true;
        }).length;
      }),
      create: vi.fn(async ({ data }) => {
        const entry = {
          id: nextId("qe"),
          notes: null,
          notifiedAt: null,
          completedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        entries.push(entry);
        return entry;
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        for (const e of entries) {
          if (where.id && e.id !== where.id) continue;
          if (typeof where.status === "string" && e.status !== where.status) continue;
          if (where.status?.in && !where.status.in.includes(e.status)) continue;
          if (where.notifiedAt === null && e.notifiedAt !== null) continue;
          Object.assign(e, data, { updatedAt: new Date() });
          count += 1;
        }
        return { count };
      }),
    },
    notificationLog: {
      create: vi.fn(async ({ data }) => {
        const log = { id: nextId("nl"), createdAt: new Date(), ...data };
        notificationLogs.push(log);
        return log;
      }),
      findMany: vi.fn(async ({ where }) =>
        notificationLogs.filter((l) => l.queueEntryId === where.queueEntryId),
      ),
    },
    pendingSignup: {
      create: vi.fn(async ({ data }) => {
        const row = { id: nextId("ps"), usedAt: null, createdAt: new Date(), ...data };
        pendingSignups.push(row);
        return row;
      }),
      // A copy, as a row read from a real database is: later writes don't change it.
      findUnique: vi.fn(async ({ where }) => {
        const row = pendingSignups.find((p) => p.tokenHash === where.tokenHash || p.id === where.id);
        return row ? { ...row } : null;
      }),
      update: vi.fn(async ({ where, data }) => Object.assign(pendingSignups.find((p) => p.id === where.id)!, data)),
      deleteMany: vi.fn(async ({ where }) => {
        const keep = pendingSignups.filter((p) => p.email !== where.email);
        const count = pendingSignups.length - keep.length;
        pendingSignups.splice(0, pendingSignups.length, ...keep);
        return { count };
      }),
      count: vi.fn(
        async ({ where }) =>
          pendingSignups.filter((p) => p.email === where.email && p.usedAt === null && p.expiresAt > where.expiresAt.gt).length,
      ),
      updateMany: vi.fn(async ({ where, data }) => {
        const hit = pendingSignups.filter((p) => p.id === where.id && p.usedAt === null);
        hit.forEach((p) => Object.assign(p, data));
        return { count: hit.length };
      }),
    },
    auditLog: {
      create: vi.fn(async ({ data }) => {
        const aud = { id: nextId("aud"), ...data };
        auditLogs.push(aud);
        return aud;
      }),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
  };

  return db as unknown as ReturnType<typeof prismaModule.getPrisma>;
}

const json = (url: string, body: unknown) =>
  new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/**
 * QM-112: sign up, follow the confirmation link from the email (the only place its token exists),
 * then sign in. Returns the access token.
 */
async function signUpAndConfirm(body: { email: string; password: string } & Record<string, unknown>): Promise<string> {
  const reg = await registerPost(json("http://localhost/api/v1/auth/register", body));
  expect(reg.status).toBe(202);
  const text = vi.mocked(resendModule.sendEmail).mock.calls.at(-1)![0].text;
  const token = /verify-email\?token=([a-f0-9]+)/.exec(text)![1];
  expect((await verifyEmailPost(json("http://localhost/api/v1/auth/verify-email", { token, password: body.password }))).status).toBe(200);
  const login = await loginPost(json("http://localhost/api/v1/auth/login", { email: body.email, password: body.password }));
  expect(login.status).toBe(200);
  return (await login.json()).tokens.accessToken as string;
}

describe("Queue Manager MVP E2E Multi-Role Journey", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
    process.env.WEB_APP_URL = "https://app.example.com";
    vi.spyOn(resendModule, "sendEmail").mockResolvedValue({ ok: true, id: "email_1" });
  });

  it("executes Register -> Location -> User Join -> Operator Walk-In -> Provider Call/Complete -> Notifications -> Insights", async () => {
    const mockDb = createInMemoryPrisma();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(mockDb);

    // 1. Register SERVICE_PROVIDER & create ServiceLocation & invite OPERATOR
    const spToken = await signUpAndConfirm({
          name: "Dr. Rohikar",
          email: "provider@clinic.example",
          password: "Password123!",
          role: "SERVICE_PROVIDER",
          organizationName: "Rohikar Clinic",
          category: "Clinic",
        });

    const locRes = await locationsPost(
      new Request("http://localhost/api/v1/locations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${spToken}`,
        },
        body: JSON.stringify({
          name: "OPD Counter 1",
          timezone: "Asia/Kolkata",
          isQueueOpen: true,
          notifyThreshold: 2,
        }),
      }),
    );
    expect(locRes.status).toBe(201);
    const locationId = (await locRes.json()).location.id as string;

    const invRes = await inviteOperatorPost(
      new Request("http://localhost/api/v1/auth/invite-operator", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${spToken}`,
        },
        body: JSON.stringify({
          locationId,
          name: "Front Desk",
          email: "desk@clinic.example",
        }),
      }),
    );
    expect(invRes.status).toBe(201);

    // 2. Register USER & join queue online
    const userToken = await signUpAndConfirm({
          name: "Rohit",
          email: "rohit@example.com",
          password: "Password123!",
          phone: "+919876543210",
          role: "USER",
        });
    // QM-30: the phone given at registration is stored, so queue join can use it.
    expect(
      (await mockDb.user.findUnique({ where: { email: "rohit@example.com" } }))?.phone,
    ).toBe("+919876543210");

    // QM-214: joining with alerts needs a verified phone (the verify routes run against Postgres in
    // auth/phone/phone-verification.db.test.ts); the in-memory account is marked verified here.
    Object.assign((await mockDb.user.findUnique({ where: { email: "rohit@example.com" } }))!, { phoneVerifiedAt: new Date() });

    // QM-81: a new clinic waits for the founder's review; until then a visitor's join answers 404.
    const joinBody = { locationId, smsConsent: true, idempotencyKey: "e2e-join-key-1234" };
    const earlyJoin = await joinPost(
      new Request("http://localhost/api/v1/queue/join", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${userToken}` },
        body: JSON.stringify(joinBody),
      }),
    );
    expect(earlyJoin.status).toBe(404);
    // The founder approves it (apps/api/scripts/review-clinics.ts; no API route can).
    const joinedLocation = await mockDb.serviceLocation.findUnique({ where: { id: locationId } });
    const clinic = await mockDb.organization.findUnique({ where: { id: joinedLocation!.organizationId } });
    clinic!.reviewStatus = "APPROVED";

    const joinRes = await joinPost(
      new Request("http://localhost/api/v1/queue/join", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userToken}`,
        },
        body: JSON.stringify({
          locationId,
          smsConsent: true,
          idempotencyKey: "e2e-join-key-1234",
        }),
      }),
    );
    expect(joinRes.status).toBe(201);
    await runAfterTasks(); // alerts are sent after each response (QM-70)
    const joinedEntry = (await joinRes.json()).entry;
    expect(joinedEntry.tokenNumber).toBe(1);

    // USER blocked from walk-in & insights
    const userWalkInForbidden = await walkInPost(
      new Request("http://localhost/api/v1/queue/walk-in", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userToken}`,
        },
        body: JSON.stringify({
          locationId,
          patientName: "Hack",
          phoneNumber: "+919800000000",
        }),
      }),
    );
    expect(userWalkInForbidden.status).toBe(403);

    const userInsightsForbidden = await insightsGet(
      new Request("http://localhost/api/v1/insights", {
        headers: { Authorization: `Bearer ${userToken}` },
      }),
    );
    expect(userInsightsForbidden.status).toBe(403);

    // 3. SERVICE_PROVIDER adds walk-in (operator-absent fallback) & checks live queue
    const walkInRes = await walkInPost(
      new Request("http://localhost/api/v1/queue/walk-in", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${spToken}`,
        },
        body: JSON.stringify({
          locationId,
          patientName: "Meera",
          gender: "FEMALE",
          age: 29,
          phoneNumber: "+919811111111",
          smsConsent: true,
        }),
      }),
    );
    expect(walkInRes.status).toBe(201);
    await runAfterTasks(); // alerts are sent after each response (QM-70)
    expect((await walkInRes.json()).entry.tokenNumber).toBe(2);

    const liveRes = await liveGet(
      new Request(`http://localhost/api/v1/queue/live?locationId=${locationId}`, {
        headers: { Authorization: `Bearer ${spToken}` },
      }),
    );
    expect(liveRes.status).toBe(200);
    expect((await liveRes.json()).entries).toHaveLength(2);

    // 4. Call next & complete token #1 with notes; verify notification logs on token #1
    const callRes = await callNextPost(
      new Request("http://localhost/api/v1/queue/call-next", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${spToken}`,
        },
        body: JSON.stringify({ locationId }),
      }),
    );
    expect(callRes.status).toBe(200);
    await runAfterTasks(); // alerts are sent after each response (QM-70)
    expect((await callRes.json()).entry.id).toBe(joinedEntry.id);

    const completeRes = await statusPatch(
      new Request(`http://localhost/api/v1/queue/${joinedEntry.id}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${spToken}`,
        },
        body: JSON.stringify({
          status: "COMPLETED",
          notes: "Consultation finished",
        }),
      }),
      { params: Promise.resolve({ id: joinedEntry.id }) },
    );
    expect(completeRes.status).toBe(200);
    await runAfterTasks(); // alerts are sent after each response (QM-70)
    expect((await completeRes.json()).entry.status).toBe("COMPLETED");

    const myRes = await myGet(
      new Request("http://localhost/api/v1/queue/my", {
        headers: { Authorization: `Bearer ${userToken}` },
      }),
    );
    expect(myRes.status).toBe(200);
    expect((await myRes.json()).entries[0].status).toBe("COMPLETED");

    const notifRes = await notificationsGet(
      new Request(`http://localhost/api/v1/queue/${joinedEntry.id}/notifications`, {
        headers: { Authorization: `Bearer ${userToken}` },
      }),
      { params: Promise.resolve({ id: joinedEntry.id }) },
    );
    expect(notifRes.status).toBe(200);
    expect((await notifRes.json()).notifications.length).toBeGreaterThanOrEqual(1);

    // 5. SERVICE_PROVIDER checks Insights KPIs
    const insightsRes = await insightsGet(
      new Request(`http://localhost/api/v1/insights?locationId=${locationId}&range=7d`, {
        headers: { Authorization: `Bearer ${spToken}` },
      }),
    );
    expect(insightsRes.status).toBe(200);
    expect((await insightsRes.json()).insights).toMatchObject({
      totalEntries: 2,
      totalServed: 1,
      onlineCount: 1,
      walkInCount: 1,
      noShowCount: 0,
    });

    // 6. QM-67: the desk closes the day (the walk-in still waiting expires), a second visitor
    // can't join, the provider reopens and the visitor gets a token.
    const dayRequest = (token: string) =>
      new Request("http://localhost/api/v1/queue/day", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ locationId }),
      });
    const closeRes = await closeDayPost(dayRequest(spToken));
    expect(closeRes.status).toBe(200);
    expect(await closeRes.json()).toMatchObject({ expired: 1, location: { isQueueOpen: true, closedForToday: true } });

    const lateToken = await signUpAndConfirm({
          name: "Meera",
          email: "meera@example.com",
          password: "Password123!",
          phone: "+919876500000",
          role: "USER",
        });
    const lateJoin = () =>
      joinPost(
        new Request("http://localhost/api/v1/queue/join", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${lateToken}` },
          body: JSON.stringify({ locationId, smsConsent: false, idempotencyKey: "e2e-late-join-0001" }),
        }),
      );
    const refused = await lateJoin();
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe("QUEUE_CLOSED");

    const reopenRes = await reopenPost(dayRequest(spToken));
    expect(reopenRes.status).toBe(200);
    expect((await reopenRes.json()).location.closedForToday).toBe(false);
    expect((await lateJoin()).status).toBe(201);
  });
});
