import * as Sentry from "@sentry/nextjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isAllowedTextDestination, recipientHash, textAlertCaps, textAlertChannel } from "./textAlertGuard";

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));

// QM-213. The reservation, caps and sweep run against Postgres in textAlertCaps.db.test.ts.
describe("text alert guard settings", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("allows Indian mobile numbers only", () => {
    for (const ok of ["+919811111111", "+916000000000", "+917999999999", "+918123456789"]) {
      expect(isAllowedTextDestination(ok), ok).toBe(true);
    }
    for (const bad of [
      "+12025550143",
      "+447700900143",
      "+911123456789", // a landline (Delhi)
      "+915123456789", // starts with 5
      "+91981111111", // too short
      "+9198111111111", // too long
      "919811111111",
      "+91 9811111111",
      "+919811111111\n",
      "",
    ]) {
      expect(isAllowedTextDestination(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("sends SMS unless TEXT_ALERT_CHANNEL is WHATSAPP", () => {
    expect(textAlertChannel({})).toBe("SMS");
    expect(textAlertChannel({ TEXT_ALERT_CHANNEL: "SMS" })).toBe("SMS");
    expect(textAlertChannel({ TEXT_ALERT_CHANNEL: " whatsapp " })).toBe("WHATSAPP");
    expect(textAlertChannel({ TEXT_ALERT_CHANNEL: "BOTH" })).toBe("SMS");
  });

  it("uses the documented defaults when the caps are unset or empty", () => {
    expect(textAlertCaps({})).toEqual({ ticket: 1, phone: 6, account: 6, organization: 300, global: 1000 });
    expect(textAlertCaps({ TEXT_ALERT_CAP_PHONE_DAY: "  " }).phone).toBe(6);
  });

  it("reads whole numbers, and fails closed on anything else, naming only the variable", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      textAlertCaps({
        TEXT_ALERT_CAP_TICKET: "2",
        TEXT_ALERT_CAP_PHONE_DAY: "0",
        TEXT_ALERT_CAP_ACCOUNT_DAY: "-1",
        TEXT_ALERT_CAP_ORGANIZATION_DAY: "1,000",
        TEXT_ALERT_CAP_GLOBAL_DAY: "1e3",
      }),
    ).toEqual({ ticket: 2, phone: 0, account: 0, organization: 0, global: 0 });
    expect(error).toHaveBeenCalledWith(
      "[notifications] TEXT_ALERT_CAP_GLOBAL_DAY is not a whole number, so no text alert goes out until it is fixed",
    );
    expect(Sentry.captureMessage).toHaveBeenCalledWith("Text alert cap misconfigured", {
      level: "error",
      tags: { variable: "TEXT_ALERT_CAP_ORGANIZATION_DAY" },
      fingerprint: ["text-alert-cap-misconfigured", "TEXT_ALERT_CAP_ORGANIZATION_DAY"],
    });
    expect(JSON.stringify([error.mock.calls, vi.mocked(Sentry.captureMessage).mock.calls])).not.toContain("1,000");
  });

  it("hashes a number with a key of its own, never returning the number", () => {
    vi.stubEnv("JWT_SECRET", "secret-a");
    const a = recipientHash("+919811111111");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(recipientHash("+919811111111"));
    expect(a).not.toBe(recipientHash("+919822222222"));
    vi.stubEnv("JWT_SECRET", "secret-b");
    expect(recipientHash("+919811111111")).not.toBe(a);
  });
});
