import * as Sentry from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isPhoneVerificationConfigured,
  resetVerifyProviderStateForTests,
  selectPhoneVerifyProvider,
} from "./verifyProvider";

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));

/**
 * QM-214, ADR-008 decision 6: which Verify provider start and check use. The fake (dev only) opens
 * only on a positive opt-in, `PHONE_VERIFY_FAKE=1` with `SENTRY_ENVIRONMENT` itself `development`,
 * never next to a set Twilio variable and never without its code; an unconfigured Verify is never
 * a reason to pick it.
 */
const REAL = {
  TWILIO_ACCOUNT_SID: "AC214",
  TWILIO_API_KEY_SID: "SK214",
  TWILIO_API_KEY_SECRET: "key-secret",
  TWILIO_VERIFY_SERVICE_SID: "VA214",
};
const FAKE = { PHONE_VERIFY_FAKE: "1", SENTRY_ENVIRONMENT: "development", PHONE_VERIFY_FAKE_CODE: "246810" };

// Every Twilio variable the code knows of today (ADR-008 (b)).
const TWILIO_VARIABLES = [
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_API_KEY_SID",
  "TWILIO_API_KEY_SECRET",
  "TWILIO_SMS_FROM",
  "TWILIO_WHATSAPP_FROM",
  "TWILIO_WHATSAPP_CONTENT_SID_APPROACHING",
  "TWILIO_WHATSAPP_CONTENT_SID_NEXT",
  "TWILIO_WHATSAPP_CONTENT_SID_CALLED",
  "TWILIO_VERIFY_SERVICE_SID",
];

describe("selectPhoneVerifyProvider (QM-214)", () => {
  beforeEach(() => {
    resetVerifyProviderStateForTests();
    vi.mocked(Sentry.captureMessage).mockClear();
  });
  afterEach(() => vi.restoreAllMocks());

  it("is not configured with nothing set, also outside production: never the fake by default", () => {
    for (const env of [{}, { NODE_ENV: "development" }, { NODE_ENV: "test" }, { NODE_ENV: "production" }]) {
      expect(selectPhoneVerifyProvider(env)).toEqual({ ok: false, reason: "NOT_CONFIGURED" });
      expect(isPhoneVerificationConfigured(env)).toBe(false);
    }
  });

  it("uses Twilio Verify with the service id and the Restricted API Key", () => {
    const choice = selectPhoneVerifyProvider(REAL);
    expect(choice).toMatchObject({ ok: true, fake: false });
    expect(isPhoneVerificationConfigured(REAL)).toBe(true);
    // The Auth Token is never enough: the key is.
    for (const missing of Object.keys(REAL)) {
      const env: Record<string, string> = { ...REAL, TWILIO_AUTH_TOKEN: "token" };
      delete env[missing];
      expect(selectPhoneVerifyProvider(env), missing).toEqual({ ok: false, reason: "NOT_CONFIGURED" });
    }
  });

  it("opens the fake only with the opt-in and SENTRY_ENVIRONMENT=development, and no Twilio variable", () => {
    expect(selectPhoneVerifyProvider(FAKE)).toMatchObject({ ok: true, fake: true });
    expect(isPhoneVerificationConfigured(FAKE)).toBe(true);
  });

  it("stays closed without SENTRY_ENVIRONMENT=development exactly, whatever NODE_ENV says", () => {
    for (const sentryEnvironment of [undefined, "", "production", "Development", "development ", "dev", "staging"]) {
      const env: Record<string, string | undefined> = { ...FAKE, SENTRY_ENVIRONMENT: sentryEnvironment, NODE_ENV: "development" };
      expect(selectPhoneVerifyProvider(env), String(sentryEnvironment)).toEqual({ ok: false, reason: "NOT_CONFIGURED" });
    }
  });

  it("stays closed without the opt-in exactly 1", () => {
    for (const optIn of [undefined, "", "0", "true", "yes", " 1"]) {
      const env: Record<string, string | undefined> = { ...FAKE, PHONE_VERIFY_FAKE: optIn };
      expect(selectPhoneVerifyProvider(env), String(optIn)).toEqual({ ok: false, reason: "NOT_CONFIGURED" });
    }
  });

  it("refuses the opt-in next to any set Twilio variable, and reports it", () => {
    for (const name of TWILIO_VARIABLES) {
      resetVerifyProviderStateForTests();
      vi.mocked(Sentry.captureMessage).mockClear();
      expect(selectPhoneVerifyProvider({ ...FAKE, [name]: "set" }), name).toEqual({ ok: false, reason: "FAKE_BESIDE_TWILIO" });
      expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
      // Named facts only, never a value.
      expect(JSON.stringify(vi.mocked(Sentry.captureMessage).mock.calls)).not.toContain("set\"");
    }
  });

  it("refuses the opt-in next to a Twilio variable it doesn't know of yet", () => {
    expect(selectPhoneVerifyProvider({ ...FAKE, TWILIO_FUTURE_X: "x" })).toEqual({ ok: false, reason: "FAKE_BESIDE_TWILIO" });
  });

  it("refuses the opt-in next to real Verify credentials, even without SENTRY_ENVIRONMENT=development", () => {
    expect(selectPhoneVerifyProvider({ ...REAL, PHONE_VERIFY_FAKE: "1" })).toEqual({ ok: false, reason: "FAKE_BESIDE_TWILIO" });
    expect(isPhoneVerificationConfigured({ ...REAL, PHONE_VERIFY_FAKE: "1" })).toBe(false);
  });

  it("ignores a Twilio variable set to an empty string: the fake still opens", () => {
    expect(selectPhoneVerifyProvider({ ...FAKE, TWILIO_ACCOUNT_SID: "", TWILIO_VERIFY_SERVICE_SID: "" })).toMatchObject({
      ok: true,
      fake: true,
    });
  });

  it("refuses the fake without a six-digit PHONE_VERIFY_FAKE_CODE", () => {
    for (const code of [undefined, "", "12345", "1234567", "abcdef"]) {
      expect(selectPhoneVerifyProvider({ ...FAKE, PHONE_VERIFY_FAKE_CODE: code }), String(code)).toEqual({
        ok: false,
        reason: "FAKE_CODE_MISSING",
      });
    }
  });

  it("reports the opt-in beside Twilio once per process", () => {
    selectPhoneVerifyProvider({ ...FAKE, TWILIO_SMS_FROM: "+1500" });
    selectPhoneVerifyProvider({ ...FAKE, TWILIO_SMS_FROM: "+1500" });
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
  });
});

describe("the fake Verify provider (dev only)", () => {
  beforeEach(() => resetVerifyProviderStateForTests());
  afterEach(() => vi.restoreAllMocks());

  it("sends nothing, logs no phone, and approves only its configured code", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
    const choice = selectPhoneVerifyProvider(FAKE);
    if (!choice.ok) throw new Error("expected the fake");
    const started = await choice.provider.start("+919876543210");
    expect(started).toMatchObject({ ok: true });
    const sid = started.ok ? started.verificationSid : "";
    expect(await choice.provider.check(sid, "246810")).toBe("APPROVED");
    expect(await choice.provider.check(sid, "111111")).toBe("PENDING");
    expect(fetchSpy).not.toHaveBeenCalled();
    for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toContain("9876543210");
  });
});

describe("the Twilio Verify provider", () => {
  beforeEach(() => resetVerifyProviderStateForTests());
  afterEach(() => vi.restoreAllMocks());

  const twilio = () => {
    const choice = selectPhoneVerifyProvider(REAL);
    if (!choice.ok) throw new Error("expected Twilio");
    return choice.provider;
  };

  it("starts an SMS verification with the API key, and returns its id", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ sid: "VE123", status: "pending" }), { status: 201 }));
    expect(await twilio().start("+919876543210")).toEqual({ ok: true, verificationSid: "VE123" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://verify.twilio.com/v2/Services/VA214/Verifications");
    expect(new URLSearchParams(String(init.body)).get("To")).toBe("+919876543210");
    expect(new URLSearchParams(String(init.body)).get("Channel")).toBe("sms");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from("SK214:key-secret").toString("base64")}`);
  });

  it("refuses to start for anything but an Indian mobile, without calling Twilio", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    await expect(twilio().start("+14155551234")).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps a refused start to a fixed code", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("{}", { status: 400 }));
    expect(await twilio().start("+919876543210")).toEqual({ ok: false, errorCode: "PROVIDER_REJECTED" });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("{}", { status: 503 }));
    expect(await twilio().start("+919876543210")).toEqual({ ok: false, errorCode: "PROVIDER_UNAVAILABLE" });
  });

  it("checks by the verification's id and the code, and maps the answer", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const answer = (status: number, body: unknown) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

    answer(200, { status: "approved" });
    expect(await twilio().check("VE123", "123456")).toBe("APPROVED");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://verify.twilio.com/v2/Services/VA214/VerificationCheck");
    const form = new URLSearchParams(String(init.body));
    expect(form.get("VerificationSid")).toBe("VE123");
    expect(form.get("Code")).toBe("123456");
    // Never by phone: the binding is our row, not the number.
    expect(form.get("To")).toBeNull();

    answer(200, { status: "pending" });
    expect(await twilio().check("VE123", "000000")).toBe("PENDING");
    answer(200, { status: "canceled" });
    expect(await twilio().check("VE123", "000000")).toBe("NOT_FOUND");
    answer(404, { code: 20404 });
    expect(await twilio().check("VE123", "000000")).toBe("NOT_FOUND");
    answer(429, { code: 60202 });
    expect(await twilio().check("VE123", "000000")).toBe("NOT_FOUND");
    // A credential or permission fault isn't a wrong code.
    for (const status of [400, 401, 403]) {
      answer(status, {});
      expect(await twilio().check("VE123", "000000"), String(status)).toBe("UNAVAILABLE");
    }
    answer(500, {});
    expect(await twilio().check("VE123", "000000")).toBe("UNAVAILABLE");
    fetchMock.mockRejectedValueOnce(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
    expect(await twilio().check("VE123", "000000")).toBe("UNAVAILABLE");
  });
});
