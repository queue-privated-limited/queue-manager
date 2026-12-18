import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultNotificationProviders, type NotificationPayload } from "./providers";
import { isSmsConfigured } from "./smsConfigured";

const payload: NotificationPayload = {
  kind: "APPROACHING",
  queueEntryId: "qe_1",
  locationName: "OPD Counter 1",
  patientName: "Rohit",
  tokenNumber: 4,
  positionAhead: 1,
  phoneNumber: "+919876543210",
  userId: "u_1",
};

const CREDENTIALS = { TWILIO_ACCOUNT_SID: "AC123", TWILIO_AUTH_TOKEN: "token", TWILIO_SMS_FROM: "+15550001111" };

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
    ["production", { TWILIO_ACCOUNT_SID: "AC123", TWILIO_AUTH_TOKEN: "token" }, false],
    ["production", { TWILIO_ACCOUNT_SID: "AC123", TWILIO_SMS_FROM: "+15550001111" }, false],
    ["production", { TWILIO_AUTH_TOKEN: "token", TWILIO_SMS_FROM: "+15550001111" }, false],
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
});
