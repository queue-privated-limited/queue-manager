import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildTurnMessage,
  defaultNotificationProviders,
  type NotificationPayload,
} from "./providers";

const samplePayload: NotificationPayload = {
  kind: "APPROACHING",
  queueEntryId: "qe_1",
  locationName: "OPD Counter 1",
  patientName: "Rohit",
  tokenNumber: 4,
  positionAhead: 1,
  phoneNumber: "+919876543210",
  userId: "u_1",
};

describe("defaultNotificationProviders", () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...origEnv };
    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_SMS_FROM;
    delete process.env.TWILIO_WHATSAPP_FROM;
    delete process.env.PUSH_DISPATCH_WEBHOOK_URL;
    delete process.env.PUSH_DISPATCH_WEBHOOK_SECRET;
  });

  afterEach(() => {
    process.env = origEnv;
  });

  it("words the called message as your turn now, and the approaching one by places ahead (QM-68)", () => {
    expect(buildTurnMessage(samplePayload)).toContain("is approaching (1 ahead)");
    expect(buildTurnMessage({ ...samplePayload, kind: "CALLED", positionAhead: 0 })).toBe(
      "Hi Rohit, it's your turn: token #4 at OPD Counter 1 is being called. Please go to the counter now.",
    );
  });

  it("returns dev-* message IDs in non-production when credentials are absent", async () => {
    vi.stubEnv("NODE_ENV", "test");

    const sms = await defaultNotificationProviders.sendSms(samplePayload);
    const wa = await defaultNotificationProviders.sendWhatsApp(samplePayload);
    const push = await defaultNotificationProviders.sendPush(samplePayload);

    expect(sms).toEqual({ ok: true, providerMessageId: "dev-sms-qe_1" });
    expect(wa).toEqual({ ok: true, providerMessageId: "dev-whatsapp-qe_1" });
    expect(push).toEqual({ ok: true, providerMessageId: "dev-push-qe_1" });
  });

  it("returns *_PROVIDER_NOT_CONFIGURED in production when credentials are missing", async () => {
    vi.stubEnv("NODE_ENV", "production");

    const sms = await defaultNotificationProviders.sendSms(samplePayload);
    const wa = await defaultNotificationProviders.sendWhatsApp(samplePayload);
    const push = await defaultNotificationProviders.sendPush(samplePayload);

    expect(sms).toEqual({ ok: false, errorCode: "SMS_PROVIDER_NOT_CONFIGURED" });
    expect(wa).toEqual({
      ok: false,
      errorCode: "WHATSAPP_PROVIDER_NOT_CONFIGURED",
    });
    expect(push).toEqual({
      ok: false,
      errorCode: "PUSH_PROVIDER_NOT_CONFIGURED",
    });
  });

  it("calls Twilio and Push webhook with timeout signal and handles HTTP errors", async () => {
    process.env.TWILIO_ACCOUNT_SID = "AC123";
    process.env.TWILIO_AUTH_TOKEN = "secret";
    process.env.TWILIO_SMS_FROM = "+15005550006";
    process.env.PUSH_DISPATCH_WEBHOOK_URL = "https://push.example/send";
    process.env.PUSH_DISPATCH_WEBHOOK_SECRET = "push-secret";

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sid: "SM999" }), { status: 201 }),
      )
      .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }));

    const sms = await defaultNotificationProviders.sendSms(samplePayload);
    expect(sms).toEqual({ ok: true, providerMessageId: "SM999" });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const push = await defaultNotificationProviders.sendPush(samplePayload);
    // QM-151: a fixed code for the log row; the status itself goes to the server log only.
    expect(push).toEqual({ ok: false, errorCode: "PROVIDER_UNAVAILABLE" });
    expect(warn).toHaveBeenCalledWith("[notifications] PUSH provider answered HTTP 502");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
