import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultNotificationProviders, type TextAlert } from "./providers";
import { isSmsConfigured } from "./smsConfigured";

const payload: TextAlert = {
  kind: "APPROACHING",
  queueEntryId: "qe_1",
  tokenNumber: 4,
  positionAhead: 1,
  phoneNumber: "+919876543210",
};

const CREDENTIALS = {
  TWILIO_ACCOUNT_SID: "AC123",
  TWILIO_API_KEY_SID: "SK123",
  TWILIO_API_KEY_SECRET: "key-secret",
  TWILIO_SMS_FROM: "+15550001111",
};

function setEnv(nodeEnv: string, credentials: Partial<typeof CREDENTIALS>) {
  vi.stubEnv("NODE_ENV", nodeEnv);
  for (const name of Object.keys(CREDENTIALS) as (keyof typeof CREDENTIALS)[]) {
    vi.stubEnv(name, credentials[name] ?? "");
  }
}

// QM-212: one "SMS configured" predicate, the one the SMS provider uses, so consent is never stored
// for alerts that can't be sent.
describe("isSmsConfigured", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ sid: "SM1" }), { status: 201 })));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    ["production", {}, false],
    ["production", { ...CREDENTIALS, TWILIO_SMS_FROM: "" }, false],
    ["production", { ...CREDENTIALS, TWILIO_ACCOUNT_SID: "" }, false],
    ["production", { ...CREDENTIALS, TWILIO_API_KEY_SID: "" }, false],
    ["production", { ...CREDENTIALS, TWILIO_API_KEY_SECRET: "" }, false],
    ["production", CREDENTIALS, true],
    // Outside production the provider simulates a send without credentials.
    ["test", {}, true],
    ["development", {}, true],
  ] as const)("in %s with %j is %s, and agrees with the SMS provider", async (nodeEnv, credentials, configured) => {
    setEnv(nodeEnv, credentials);
    expect(isSmsConfigured()).toBe(configured);
    const sent = await defaultNotificationProviders.sendSms(payload);
    expect(sent.errorCode === "SMS_PROVIDER_NOT_CONFIGURED").toBe(!configured);
  });

  // QM-213: alerts go on one channel; with TEXT_ALERT_CHANNEL=WHATSAPP that channel decides.
  const WHATSAPP = {
    TWILIO_WHATSAPP_FROM: "+15550002222",
    TWILIO_WHATSAPP_CONTENT_SID_APPROACHING: "HXa",
    TWILIO_WHATSAPP_CONTENT_SID_NEXT: "HXn",
    TWILIO_WHATSAPP_CONTENT_SID_CALLED: "HXc",
  };
  it.each([
    ["SMS credentials only", {}, false],
    ["no WhatsApp sender", { ...WHATSAPP, TWILIO_WHATSAPP_FROM: "" }, false],
    ["a template SID missing", { ...WHATSAPP, TWILIO_WHATSAPP_CONTENT_SID_CALLED: "" }, false],
    ["sender and every template", WHATSAPP, true],
  ] as const)("with TEXT_ALERT_CHANNEL=WHATSAPP in production and %s is %s", (_label, whatsApp, configured) => {
    setEnv("production", CREDENTIALS);
    vi.stubEnv("TEXT_ALERT_CHANNEL", "WHATSAPP");
    for (const [name, value] of Object.entries({ ...Object.fromEntries(Object.keys(WHATSAPP).map((k) => [k, ""])), ...whatsApp })) {
      vi.stubEnv(name, value);
    }
    expect(isSmsConfigured()).toBe(configured);
  });
});
