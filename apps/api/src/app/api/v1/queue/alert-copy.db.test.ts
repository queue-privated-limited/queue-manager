import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { PrismaClient } from "../../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { callNext } from "@/lib/queue/lifecycle";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { dropAfterTasks, runAfterTasks } from "@/test/after-response";
import { uniqueIndianMobile } from "@/test/phones";
import { testDatabaseUrl } from "@/test/testDatabase";
import { POST as joinPost } from "./join/route";
import { POST as walkInPost } from "./walk-in/route";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));

/**
 * QM-129 against a real Postgres, through the real routes and providers (only `fetch` is faked):
 * an online join by a visitor whose account name holds a link texts the fixed copy, and renaming
 * the location between the call and the send changes nothing. QM-213: a walk-in named by staff
 * gets no text at all, and each alert goes out as SMS only.
 * Runs only when TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm129${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const PHONE = uniqueIndianMobile();
const PHONE2 = uniqueIndianMobile();
const SMISH = "Pay Rs 500 at https://bit.ly/x9Kq";

const COPY = {
  next: (t: number) => `Queue Manager: token ${t} is next. Please go to the counter.`,
  called: (t: number) => `Queue Manager: token ${t}, it's your turn now. Please go to the counter.`,
};

describe.skipIf(!url)("alert texts carry only the fixed copy (QM-129)", () => {
  let db: PrismaClient;
  let fetchMock: MockInstance<typeof fetch>;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-129 Clinic", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.user.createMany({
      data: [
        { id: id("owner"), name: "Owner", email: `${id("owner")}@qm129.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
        // Registration takes any name; join copies it into the ticket's patientName.
        { id: id("visitor"), name: SMISH, email: `${id("visitor")}@qm129.example`, passwordHash: "x", role: "USER", phone: PHONE },
        { id: id("visitor2"), name: "Asha", email: `${id("visitor2")}@qm129.example`, passwordHash: "x", role: "USER", phone: PHONE2 },
      ],
    });
    // QM-214: text alerts go to the account's verified phone, read at send time; an insert can't start verified.
    await db.user.updateMany({ where: { id: { in: [id("visitor"), id("visitor2")] } }, data: { phoneVerifiedAt: new Date() } });
    await db.serviceLocation.createMany({
      data: ["walkin", "join", "rename"].map((name) => ({
        id: id(name),
        organizationId: id("org"),
        // The rename case starts benign, so its rename is what would change the text.
        name: name === "rename" ? "City Clinic OPD" : `SBI KYC blocked call 9876543210 ${name}`,
        timezone: "Asia/Kolkata",
      })),
    });
  });

  afterAll(async () => {
    if (!db) return;
    const entries = await db.queueEntry.findMany({ where: { locationId: { startsWith: run } }, select: { id: true } });
    const entryIds = entries.map((e) => e.id);
    await db.auditLog.deleteMany({
      where: { OR: [{ entityId: { in: entryIds } }, { entityId: { startsWith: run } }, { actorId: { startsWith: run } }] },
    });
    await db.notificationLog.deleteMany({ where: { queueEntryId: { in: entryIds } } });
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
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC123");
    vi.stubEnv("TWILIO_API_KEY_SID", "SK123");
    vi.stubEnv("TWILIO_API_KEY_SECRET", "key-secret");
    vi.stubEnv("TWILIO_SMS_FROM", "+15005550006");
    vi.stubEnv("TWILIO_WHATSAPP_FROM", "+15005550007");
    vi.stubEnv("TWILIO_WHATSAPP_CONTENT_SID_APPROACHING", "HXapproaching");
    vi.stubEnv("TWILIO_WHATSAPP_CONTENT_SID_NEXT", "HXnext");
    vi.stubEnv("TWILIO_WHATSAPP_CONTENT_SID_CALLED", "HXcalled");
    vi.stubEnv("PUSH_DISPATCH_WEBHOOK_URL", "https://push.example/send");
    fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(JSON.stringify({ sid: "SM1" }), { status: 201 }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const twilioForms = () =>
    fetchMock.mock.calls
      .filter(([u]) => new URL(String(u)).hostname === "api.twilio.com")
      .map(([, init]) => Object.fromEntries(new URLSearchParams(String((init as RequestInit).body))));
  const smsBodies = () => twilioForms().filter((f) => !f.To!.startsWith("whatsapp:")).map((f) => f.Body);
  const whatsApps = () => twilioForms().filter((f) => f.To!.startsWith("whatsapp:"));

  const bearer = async (who: "owner" | "visitor" | "visitor2") => {
    const { token } = await signAccessToken({
      sub: id(who),
      email: `${id(who)}@qm129.example`,
      role: who === "owner" ? "SERVICE_PROVIDER" : "USER",
      ...(who === "owner" ? { organizationId: id("org") } : {}),
    });
    return `Bearer ${token}`;
  };
  const post = async (handler: (req: Request) => Promise<Response>, path: string, who: "owner" | "visitor" | "visitor2", body: object) =>
    handler(
      new Request(`http://localhost/api/v1/queue/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: await bearer(who) },
        body: JSON.stringify(body),
      }),
    );

  it("texts a walk-in named by staff nothing at all before a desk code (QM-215)", async () => {
    const res = await post(walkInPost, "walk-in", "owner", {
      locationId: id("walkin"),
      patientName: SMISH,
      phoneNumber: PHONE,
      smsConsent: true,
      idempotencyKey: `${run}-walkin`,
    });
    expect(res.status).toBe(201);
    await runAfterTasks();

    expect(twilioForms()).toEqual([]);
    // Verify isn't configured here, so the desk's consent isn't stored (QM-215) and no text is even
    // attempted (the guard's own WALK_IN refusal is covered in textAlertCaps.db.test.ts).
    const entry = await db.queueEntry.findFirstOrThrow({ where: { locationId: id("walkin") } });
    expect(entry.smsConsent).toBe(false);
    const refused = await db.auditLog.findMany({ where: { action: "NOTIFICATION_SUPPRESSED", entityId: entry.id } });
    expect(refused).toEqual([]);
  });

  it("texts a visitor whose account name holds a link only the fixed copy", async () => {
    const res = await post(joinPost, "join", "visitor", { locationId: id("join"), smsConsent: true, idempotencyKey: `${run}-join` });
    expect(res.status).toBe(201);
    await runAfterTasks();

    expect(smsBodies()).toEqual([COPY.next(1)]);
    expect(whatsApps()).toEqual([]);
    const sentText = JSON.stringify(fetchMock.mock.calls.map(([, init]) => (init as RequestInit).body));
    expect(sentText).not.toContain("bit.ly");
    expect(sentText).not.toContain("Pay Rs");
  });

  it("sends the same text when the location is renamed between the call and the send", async () => {
    const res = await post(joinPost, "join", "visitor2", { locationId: id("rename"), smsConsent: true, idempotencyKey: `${run}-rename` });
    expect(res.status).toBe(201);
    dropAfterTasks();

    const called = await callNext(db, { id: id("rename"), timezone: "Asia/Kolkata" }, id("owner"));
    expect(called.ok).toBe(true);
    // The owner renames the location after the call is claimed and before the alert goes out.
    await db.serviceLocation.update({ where: { id: id("rename") }, data: { name: SMISH } });
    await runAfterTasks();

    expect(smsBodies()).toEqual([COPY.called(1)]);
    expect(whatsApps()).toEqual([]);
    expect(JSON.stringify(twilioForms())).not.toContain("bit.ly");
  });
});
