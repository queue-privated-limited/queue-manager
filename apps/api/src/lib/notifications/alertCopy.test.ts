import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { dispatchCalledNotification, dispatchTurnApproachingNotifications } from "./dispatcher";

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));
// QM-213: the guard's caps need Postgres (textAlertCaps.db.test.ts); here every text alert passes it.
// QM-214: alerts go to the account's verified phone, read at send time.
const VERIFIED_ACCOUNT = { phone: "+919811111111", phoneVerifiedAt: new Date("2026-12-18T00:00:00.000Z"), deletedAt: null };

vi.mock("./textAlertGuard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./textAlertGuard")>()),
  reserveTextAlert: vi.fn(async () => ({ ok: true, logId: "log_text" })),
  settleTextAlert: vi.fn(async () => ({ id: "log_text" })),
}));

/**
 * QM-129: whatever a visitor or staff typed as a name, and whatever the owner named the location,
 * none of it reaches Twilio. The dispatcher runs with the real providers; only `fetch` is faked.
 */
const [RLO, ZWSP, CYRILLIC_A] = [0x202e, 0x200b, 0x0410].map((c) => String.fromCodePoint(c));
const HOSTILE = [
  "Pay Rs 500 at https://evil.example/pay",
  "bit.ly/x9Kq to unblock",
  "Call 9876543210 now",
  "SBI KYC blocked",
  "अ".repeat(120),
  `Asha${RLO}txt.exe`,
  `As${ZWSP}ha`,
  "Asha\nPay at bit.ly/x",
  `${CYRILLIC_A}pollo Clinic`,
];
/** A piece of each hostile value that must not appear in anything sent to Twilio (checked decoded). */
const HOSTILE_FRAGMENTS = ["evil", "http", "bit.ly", "9876543210", "SBI", "अ", RLO, ZWSP, "\n", CYRILLIC_A, "Asha", "Pay"];

const COPY = {
  next: (t: number) => `Queue Manager: token ${t} is next. Please go to the counter.`,
  called: (t: number) => `Queue Manager: token ${t}, it's your turn now. Please go to the counter.`,
};

const PHONE = "+919811111111";

type Channel = "SMS" | "WHATSAPP";
/** Each hostile name on each text channel: an alert goes out on one of them (QM-213). */
const CASES = HOSTILE.flatMap((hostile) => (["SMS", "WHATSAPP"] as const).map((channel): [Channel, string] => [channel, hostile]));

describe("alert texts carry no typed text (QM-129)", () => {
  let fetchMock: MockInstance<typeof fetch>;

  beforeEach(() => {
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

  const sent = () =>
    fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), body: String((init as RequestInit).body) }));
  const twilioForms = () =>
    sent()
      .filter((c) => new URL(c.url).hostname === "api.twilio.com")
      .map((c) => Object.fromEntries(new URLSearchParams(c.body)));
  const pushes = () =>
    sent()
      .filter((c) => new URL(c.url).hostname === "push.example")
      .map((c) => JSON.parse(c.body) as { userId: string; title: string; body: string });

  /** One text alert per alert (QM-213): on the channel the test chose, never both. */
  const expectFixed = (channel: Channel, expectedBody: string, contentSid: string, variables: Record<string, string>) => {
    const forms = twilioForms();
    expect(forms).toEqual([
      channel === "SMS"
        ? { To: PHONE, From: "+15005550006", Body: expectedBody }
        : {
            To: `whatsapp:${PHONE}`,
            From: "whatsapp:+15005550007",
            ContentSid: contentSid,
            ContentVariables: JSON.stringify(variables),
          },
    ]);
    const twilioText = JSON.stringify(forms);
    for (const fragment of HOSTILE_FRAGMENTS) expect(twilioText).not.toContain(fragment);
  };

  const pushedBodyLabel = () => {
    const [push] = pushes();
    expect(push).toBeDefined();
    return push!.body.split(": token")[0]!;
  };

  it.each(CASES)("APPROACHING by %s: patient and location named %j send only the fixed copy", async (channel, hostile) => {
    vi.stubEnv("TEXT_ALERT_CHANNEL", channel);
    const prisma = {
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({ id: "loc_1", name: hostile, notifyThreshold: 2, organizationId: "org_1" }),
      },
      queueEntry: {
        findMany: vi.fn().mockResolvedValue([
          { id: "qe_1", userId: "u_1", patientName: hostile, phoneNumber: PHONE, smsConsent: true, tokenNumber: 7, status: "WAITING", notifiedAt: null, user: VERIFIED_ACCOUNT },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      notificationLog: { create: vi.fn().mockResolvedValue({ id: "log_1" }) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: "aud_1" }) },
    } as never;

    await dispatchTurnApproachingNotifications(prisma, "loc_1", new Date("2026-12-18T00:00:00.000Z"));

    expectFixed(channel, COPY.next(7), "HXnext", { 1: "7" });
    const [push] = pushes();
    expect(push!.title).toBe("Token #7 approaching");
    // On the decoded text: JSON would escape C0 characters itself and hide them from the check.
    expect(push!.body).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(Array.from(pushedBodyLabel()).length).toBeLessThanOrEqual(60);
  });

  it.each(CASES)("CALLED by %s: patient and location named %j send only the fixed copy", async (channel, hostile) => {
    vi.stubEnv("TEXT_ALERT_CHANNEL", channel);
    const calledAt = new Date("2026-12-18T10:00:00.000Z");
    const prisma = {
      queueEntry: {
        findUnique: vi.fn().mockResolvedValue({
          id: "qe_1",
          userId: "u_1",
          patientName: hostile,
          phoneNumber: PHONE,
          smsConsent: true,
          tokenNumber: 99999,
          status: "IN_PROGRESS",
          calledAt,
          user: VERIFIED_ACCOUNT,
          locationId: "loc_1",
          location: { name: hostile, organization: { deletedAt: null, reviewStatus: "APPROVED" } },
        }),
      },
      notificationLog: { create: vi.fn().mockResolvedValue({ id: "log_1" }) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: "aud_1" }) },
    } as never;

    await dispatchCalledNotification(prisma, "qe_1", calledAt);

    expectFixed(channel, COPY.called(99999), "HXcalled", { 1: "99999" });
    const [push] = pushes();
    expect(push!.title).toBe("Token #99999: it's your turn");
    expect(push!.body).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(Array.from(pushedBodyLabel()).length).toBeLessThanOrEqual(60);
  });

  it("never pushes the patient's name", async () => {
    const calledAt = new Date("2026-12-18T10:00:00.000Z");
    const prisma = {
      queueEntry: {
        findUnique: vi.fn().mockResolvedValue({
          id: "qe_1",
          userId: "u_1",
          patientName: "Rohit Verma",
          phoneNumber: PHONE,
          smsConsent: true,
          tokenNumber: 4,
          status: "IN_PROGRESS",
          calledAt,
          user: VERIFIED_ACCOUNT,
          locationId: "loc_1",
          location: { name: "OPD Counter 1", organization: { deletedAt: null, reviewStatus: "APPROVED" } },
        }),
      },
      notificationLog: { create: vi.fn().mockResolvedValue({ id: "log_1" }) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: "aud_1" }) },
    } as never;

    await dispatchCalledNotification(prisma, "qe_1", calledAt);

    expect(pushes()).toEqual([
      { userId: "u_1", title: "Token #4: it's your turn", body: "OPD Counter 1: token 4, it's your turn now. Please go to the counter." },
    ]);
    expect(JSON.stringify(sent())).not.toContain("Rohit");
  });
});
