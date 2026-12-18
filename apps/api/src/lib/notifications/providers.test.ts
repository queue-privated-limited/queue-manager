import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPushNotification,
  buildTextAlertBody,
  defaultNotificationProviders,
  type PushAlert,
  type TextAlert,
  type TextAlertCopy,
} from "./providers";

const textAlert: TextAlert = {
  kind: "APPROACHING",
  queueEntryId: "qe_1",
  tokenNumber: 4,
  positionAhead: 1,
  phoneNumber: "+919876543210",
};

const pushAlert: PushAlert = {
  kind: "APPROACHING",
  queueEntryId: "qe_1",
  tokenNumber: 4,
  positionAhead: 1,
  userId: "u_1",
  locationName: "OPD Counter 1",
};

/** The exact copy QM-129 fixes: GSM-7, one segment, only the token and the count ahead vary. */
const COPY = {
  approaching: (t: number, n: number) =>
    `Queue Manager: token ${t}, your turn is near (${n} ahead). Please head back to the counter.`,
  next: (t: number) => `Queue Manager: token ${t} is next. Please go to the counter.`,
  called: (t: number) => `Queue Manager: token ${t}, it's your turn now. Please go to the counter.`,
};
const GSM7_SAFE = /^[A-Za-z0-9 .,:()'#]+$/;

describe("buildTextAlertBody (QM-129)", () => {
  for (const t of [1, 99999]) {
    for (const n of [0, 1, 2, 20]) {
      it(`gives the fixed APPROACHING copy for token ${t} with ${n} ahead`, () => {
        const body = buildTextAlertBody({ kind: "APPROACHING", tokenNumber: t, positionAhead: n });
        expect(body).toBe(n === 0 ? COPY.next(t) : COPY.approaching(t, n));
        expect(body.length).toBeLessThanOrEqual(160);
        expect(body).toMatch(GSM7_SAFE);
      });
    }
    it(`gives the fixed CALLED copy for token ${t}`, () => {
      const body = buildTextAlertBody({ kind: "CALLED", tokenNumber: t, positionAhead: 0 });
      expect(body).toBe(COPY.called(t));
      expect(body.length).toBeLessThanOrEqual(160);
      expect(body).toMatch(GSM7_SAFE);
    });
  }

  it("has no place for a name: the type refuses one, and one forced through is ignored", () => {
    // @ts-expect-error QM-129: the SMS/WhatsApp copy takes no patient name.
    const withPatient: TextAlertCopy = { kind: "CALLED", tokenNumber: 4, positionAhead: 0, patientName: "Pay at bit.ly/x" };
    // @ts-expect-error QM-129: nor a location name.
    const withLocation: TextAlertCopy = { kind: "CALLED", tokenNumber: 4, positionAhead: 0, locationName: "SBI KYC" };
    expect(buildTextAlertBody(withPatient)).toBe(COPY.called(4));
    expect(buildTextAlertBody(withLocation)).toBe(COPY.called(4));
  });

  it("refuses a token or count that isn't a whole number, instead of sending text built from it", () => {
    for (const bad of [Number.NaN, -1, 1.5, "4 bit.ly/x" as unknown as number]) {
      expect(() => buildTextAlertBody({ kind: "APPROACHING", tokenNumber: bad, positionAhead: 1 })).toThrow();
      expect(() => buildTextAlertBody({ kind: "APPROACHING", tokenNumber: 4, positionAhead: bad })).toThrow();
    }
  });
});

describe("buildPushNotification (QM-129)", () => {
  it("titles the alert with the token only, and words the body like the text alert at the location", () => {
    expect(buildPushNotification({ ...pushAlert, kind: "CALLED", positionAhead: 0 })).toEqual({
      title: "Token #4: it's your turn",
      body: "OPD Counter 1: token 4, it's your turn now. Please go to the counter.",
    });
    expect(buildPushNotification(pushAlert)).toEqual({
      title: "Token #4 approaching",
      body: "OPD Counter 1: token 4, your turn is near (1 ahead). Please head back to the counter.",
    });
    expect(buildPushNotification({ ...pushAlert, positionAhead: 0 }).body).toBe(
      "OPD Counter 1: token 4 is next. Please go to the counter.",
    );
  });

  it("has no place for the patient's name", () => {
    // @ts-expect-error QM-129: push carries no patient name either.
    const withPatient: PushAlert = { ...pushAlert, patientName: "Rohit" };
    expect(JSON.stringify(buildPushNotification(withPatient))).not.toContain("Rohit");
  });

  it("strips control and format characters from the location and caps it at 60 characters", () => {
    const label = (locationName: string) => buildPushNotification({ ...pushAlert, kind: "CALLED", locationName }).body.split(": token")[0]!;
    const [RLO, ZWSP, LS, PS, IDEOGRAPHIC_SPACE] = [0x202e, 0x200b, 0x2028, 0x2029, 0x3000].map((c) => String.fromCodePoint(c));
    expect(label(`OPD\nCounter${RLO} 1${ZWSP}\u0007`)).toBe("OPDCounter 1");
    expect(label(`${LS}OPD${PS} 1\r\n`)).toBe("OPD 1");
    expect(label(`OPD${IDEOGRAPHIC_SPACE}   ${ZWSP} 1`)).toBe("OPD 1");
    expect(Array.from(label("अ".repeat(120)))).toHaveLength(60);
    expect(Array.from(label("😀".repeat(80)))).toHaveLength(60);
    expect(label("x".repeat(200))).toBe("x".repeat(60));
    // Nothing left to show: the alert names the app instead.
    expect(label(`${ZWSP}${RLO}\n`)).toBe("Queue Manager");
  });
});

describe("defaultNotificationProviders", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    for (const key of [
      "TWILIO_ACCOUNT_SID",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_API_KEY_SID",
      "TWILIO_API_KEY_SECRET",
      "TWILIO_SMS_FROM",
      "TWILIO_WHATSAPP_FROM",
      "TWILIO_WHATSAPP_CONTENT_SID_APPROACHING",
      "TWILIO_WHATSAPP_CONTENT_SID_NEXT",
      "TWILIO_WHATSAPP_CONTENT_SID_CALLED",
      "PUSH_DISPATCH_WEBHOOK_URL",
      "PUSH_DISPATCH_WEBHOOK_SECRET",
    ]) {
      vi.stubEnv(key, "");
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const configureTwilio = () => {
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC123");
    vi.stubEnv("TWILIO_API_KEY_SID", "SK123");
    vi.stubEnv("TWILIO_API_KEY_SECRET", "key-secret");
    vi.stubEnv("TWILIO_SMS_FROM", "+15005550006");
    vi.stubEnv("TWILIO_WHATSAPP_FROM", "+15005550007");
    vi.stubEnv("TWILIO_WHATSAPP_CONTENT_SID_APPROACHING", "HXapproaching");
    vi.stubEnv("TWILIO_WHATSAPP_CONTENT_SID_NEXT", "HXnext");
    vi.stubEnv("TWILIO_WHATSAPP_CONTENT_SID_CALLED", "HXcalled");
  };
  const sentForm = (fetchMock: { mock: { calls: unknown[][] } }, call = 0) =>
    Object.fromEntries(new URLSearchParams(String((fetchMock.mock.calls[call]![1] as RequestInit).body)));

  it("returns dev-* message IDs in non-production when credentials are absent", async () => {
    vi.stubEnv("NODE_ENV", "test");

    const sms = await defaultNotificationProviders.sendSms(textAlert);
    const wa = await defaultNotificationProviders.sendWhatsApp(textAlert);
    const push = await defaultNotificationProviders.sendPush(pushAlert);

    expect(sms).toEqual({ ok: true, providerMessageId: "dev-sms-qe_1" });
    expect(wa).toEqual({ ok: true, providerMessageId: "dev-whatsapp-qe_1" });
    expect(push).toEqual({ ok: true, providerMessageId: "dev-push-qe_1" });
  });

  it("returns *_PROVIDER_NOT_CONFIGURED in production when credentials are missing", async () => {
    vi.stubEnv("NODE_ENV", "production");

    const sms = await defaultNotificationProviders.sendSms(textAlert);
    const wa = await defaultNotificationProviders.sendWhatsApp(textAlert);
    const push = await defaultNotificationProviders.sendPush(pushAlert);

    expect(sms).toEqual({ ok: false, errorCode: "SMS_PROVIDER_NOT_CONFIGURED" });
    expect(wa).toEqual({ ok: false, errorCode: "WHATSAPP_PROVIDER_NOT_CONFIGURED" });
    expect(push).toEqual({ ok: false, errorCode: "PUSH_PROVIDER_NOT_CONFIGURED" });
  });

  it("sends the SMS as the fixed copy and nothing else", async () => {
    configureTwilio();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ sid: "SM999" }), { status: 201 }));

    expect(await defaultNotificationProviders.sendSms(textAlert)).toEqual({ ok: true, providerMessageId: "SM999" });
    expect(sentForm(fetchMock)).toEqual({ To: "+919876543210", From: "+15005550006", Body: COPY.approaching(4, 1) });
  });

  it("authenticates with the Restricted API Key, with the account SID in the URL (QM-213)", async () => {
    configureTwilio();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ sid: "SM1" }), { status: 201 }));

    await defaultNotificationProviders.sendSms(textAlert);

    const [target, init] = fetchMock.mock.calls[0]!;
    expect(String(target)).toBe("https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json");
    const auth = (init!.headers as Record<string, string>).Authorization!;
    expect(Buffer.from(auth.replace(/^Basic /, ""), "base64").toString()).toBe("SK123:key-secret");
  });

  it("never uses the account's main Auth Token: without the API key, production sends nothing", async () => {
    configureTwilio();
    vi.stubEnv("TWILIO_API_KEY_SID", "");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "main-auth-token");
    vi.stubEnv("NODE_ENV", "production");
    const fetchMock = vi.spyOn(globalThis, "fetch");

    expect(await defaultNotificationProviders.sendSms(textAlert)).toEqual({ ok: false, errorCode: "SMS_PROVIDER_NOT_CONFIGURED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["+12025550143", "+447700900143", "+911123456789", "+9198765432101"])(
    "throws before any request for %s, which isn't an Indian mobile (QM-213)",
    async (phoneNumber) => {
      configureTwilio();
      const fetchMock = vi.spyOn(globalThis, "fetch");

      await expect(defaultNotificationProviders.sendSms({ ...textAlert, phoneNumber })).rejects.toThrow("Indian mobile");
      await expect(defaultNotificationProviders.sendWhatsApp({ ...textAlert, phoneNumber })).rejects.toThrow("Indian mobile");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["APPROACHING", 2, "HXapproaching", { 1: "4", 2: "2" }],
    ["APPROACHING", 0, "HXnext", { 1: "4" }],
    ["CALLED", 0, "HXcalled", { 1: "4" }],
  ] as const)("sends a %s WhatsApp alert (%i ahead) as an approved template with digit-only variables and no Body", async (kind, positionAhead, contentSid, variables) => {
    configureTwilio();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ sid: "SM1" }), { status: 201 }));

    await defaultNotificationProviders.sendWhatsApp({ ...textAlert, kind, positionAhead });

    const form = sentForm(fetchMock);
    expect(form).toEqual({
      To: "whatsapp:+919876543210",
      From: "whatsapp:+15005550007",
      ContentSid: contentSid,
      ContentVariables: JSON.stringify(variables),
    });
    for (const value of Object.values(JSON.parse(form.ContentVariables!) as Record<string, unknown>)) {
      expect(value).toMatch(/^\d+$/);
    }
  });

  it("refuses to send WhatsApp without the template's SID, rather than fall back to free text", async () => {
    configureTwilio();
    vi.stubEnv("TWILIO_WHATSAPP_CONTENT_SID_CALLED", "");
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await defaultNotificationProviders.sendWhatsApp({ ...textAlert, kind: "CALLED", positionAhead: 0 })).toEqual({
      ok: false,
      errorCode: "WHATSAPP_PROVIDER_NOT_CONFIGURED",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    // The variable's name, never a value, so a misconfigured production shows in the server log.
    expect(warn).toHaveBeenCalledWith("[notifications] WHATSAPP not sent: TWILIO_WHATSAPP_CONTENT_SID_CALLED is not set");
  });

  it("pushes the fixed title and the location-only body, and handles HTTP errors", async () => {
    vi.stubEnv("PUSH_DISPATCH_WEBHOOK_URL", "https://push.example/send");
    vi.stubEnv("PUSH_DISPATCH_WEBHOOK_SECRET", "push-secret");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("bad gateway", { status: 502 }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const push = await defaultNotificationProviders.sendPush(pushAlert);

    // QM-151: a fixed code for the log row; the status itself goes to the server log only.
    expect(push).toEqual({ ok: false, errorCode: "PROVIDER_UNAVAILABLE" });
    expect(warn).toHaveBeenCalledWith("[notifications] PUSH provider answered HTTP 502");
    expect(JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body))).toEqual({
      userId: "u_1",
      ...buildPushNotification(pushAlert),
    });
  });
});
