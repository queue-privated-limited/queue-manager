import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import { defaultNotificationProviders } from "@/lib/notifications/providers";
import * as prismaModule from "@/lib/prisma";
import { getLocationQueueDate } from "@/lib/queue/date";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { dropAfterTasks, runAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { PATCH as statusPatch } from "./[id]/status/route";
import { POST as callNextPost } from "./call-next/route";
import { GET as myGet } from "./my/route";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));

/**
 * QM-68 against a real Postgres: each call of a ticket gets its own `calledAt`, which the visitor's
 * app keys its signal on, and one "it's your turn" message per call goes to the ticket holder's own
 * consented number, logged with kind CALLED. Undoing the call and calling again is a new call.
 * Runs only when TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm68${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;

describe.skipIf(!url)("calling a ticket signals the visitor once per call (QM-68)", () => {
  let db: PrismaClient;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-68 Clinic", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.user.createMany({
      data: [
        { id: id("owner"), name: "Owner", email: `${id("owner")}@qm68.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
        { id: id("rohit"), name: "Rohit", email: `${id("rohit")}@qm68.example`, passwordHash: "x", role: "USER" },
        { id: id("meera"), name: "Meera", email: `${id("meera")}@qm68.example`, passwordHash: "x", role: "USER" },
      ],
    });
    await db.serviceLocation.create({
      data: { id: id("loc"), organizationId: id("org"), name: "QM-68 OPD", timezone: "Asia/Kolkata", notifyThreshold: 0 },
    });
    const queueDate = getLocationQueueDate("Asia/Kolkata");
    await db.queueEntry.createMany({
      data: [
        {
          id: id("first"),
          locationId: id("loc"),
          userId: id("rohit"),
          patientName: "Rohit",
          phoneNumber: "+919811111111",
          smsConsent: true,
          tokenNumber: 1,
          queueDate,
          status: "NOTIFIED",
          notifiedAt: new Date(),
        },
        {
          id: id("second"),
          locationId: id("loc"),
          userId: id("meera"),
          patientName: "Meera",
          phoneNumber: "+919822222222",
          smsConsent: true,
          tokenNumber: 2,
          queueDate,
        },
      ],
    });
  });

  afterAll(async () => {
    if (!db) return;
    await db.auditLog.deleteMany({ where: { OR: [{ entityId: { startsWith: run } }, { actorId: { startsWith: run } }] } });
    await db.queueEntry.deleteMany({ where: { id: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
    dropAfterTasks();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
  });

  const bearer = async (sub: string, role: "SERVICE_PROVIDER" | "USER") => {
    const { token } = await signAccessToken({
      sub: id(sub),
      email: `${sub}@qm68.example`,
      role,
      ...(role === "SERVICE_PROVIDER" ? { organizationId: id("org") } : {}),
    });
    return `Bearer ${token}`;
  };
  const deskRequest = async (path: string, method: string, body: unknown) =>
    new Request(`http://localhost/api/v1/queue/${path}`, {
      method,
      headers: { "Content-Type": "application/json", Authorization: await bearer("owner", "SERVICE_PROVIDER") },
      body: JSON.stringify(body),
    });
  const setStatus = async (status: string) =>
    statusPatch(await deskRequest(`${id("first")}/status`, "PATCH", { status }), {
      params: Promise.resolve({ id: id("first") }),
    });
  const myCalledAt = async () => {
    const res = await myGet(
      new Request("http://localhost/api/v1/queue/my", { headers: { Authorization: await bearer("rohit", "USER") } }),
    );
    const body = (await res.json()) as { entries: Array<{ id: string; status: string; calledAt: string | null }> };
    return body.entries.find((e) => e.id === id("first"));
  };
  const calledLogs = () =>
    db.notificationLog.findMany({ where: { queueEntryId: { startsWith: run }, kind: "CALLED" }, orderBy: { createdAt: "asc" } });

  it("stamps each call, sends one CALLED message per call to the holder's own number, and a new one after undo and recall", async () => {
    const sms = vi.spyOn(defaultNotificationProviders, "sendSms");

    // Call 1: call-next takes the first ticket.
    expect((await callNextPost(await deskRequest("call-next", "POST", { locationId: id("loc") }))).status).toBe(200);
    const first = await myCalledAt();
    expect(first).toMatchObject({ status: "IN_PROGRESS" });
    expect(first?.calledAt).toEqual(expect.any(String));

    await runAfterTasks();
    let logs = await calledLogs();
    expect(logs.map((l) => [l.queueEntryId, l.channel, l.status])).toEqual(
      expect.arrayContaining([
        [id("first"), "PUSH", "SENT"],
        [id("first"), "SMS", "SENT"],
        [id("first"), "WHATSAPP", "SENT"],
      ]),
    );
    expect(logs).toHaveLength(3);
    const calledTexts = sms.mock.calls.map(([p]) => p).filter((p) => p.kind === "CALLED");
    expect(calledTexts.map((p) => p.phoneNumber)).toEqual(["+919811111111"]);

    // A refresh reads the same call: same time, nothing new sent.
    expect((await myCalledAt())?.calledAt).toBe(first?.calledAt);
    await runAfterTasks();
    expect(await calledLogs()).toHaveLength(3);

    // The desk undoes the call: back in line, the call's time kept, no message.
    expect((await setStatus("WAITING")).status).toBe(200);
    expect(await myCalledAt()).toMatchObject({ status: "NOTIFIED", calledAt: first?.calledAt });
    await runAfterTasks();
    expect(await calledLogs()).toHaveLength(3);

    // Call 2: Start again. A new time, so the app signals again, and a second message.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await setStatus("IN_PROGRESS")).status).toBe(200);
    const second = await myCalledAt();
    expect(second?.status).toBe("IN_PROGRESS");
    expect(Date.parse(second!.calledAt!)).toBeGreaterThan(Date.parse(first!.calledAt!));
    await runAfterTasks();
    logs = await calledLogs();
    expect(logs).toHaveLength(6);
    expect(new Set(logs.map((l) => l.queueEntryId))).toEqual(new Set([id("first")]));
  });
});
