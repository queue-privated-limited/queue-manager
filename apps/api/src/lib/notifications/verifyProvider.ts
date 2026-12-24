import { randomBytes } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import type { NotificationErrorCode } from "@qm/shared";
import { httpErrorCode } from "./errorCodes";
import { isAllowedTextDestination } from "./textAlertGuard";

/**
 * The provider that sends and checks phone verification codes (QM-214, ADR-008 decisions 1 and 6):
 * Twilio Verify in production, a fake on the dev API only. Verify generates, stores and expires the
 * codes and limits attempts per verification; binding a code to an account, the caps and the +91
 * check stay ours (`phoneVerifyCaps.ts`).
 */
export interface PhoneVerifyProvider {
  /** Sends a code by SMS. Throws only for a network failure or a timeout. */
  start(phone: string): Promise<{ ok: true; verificationSid: string } | { ok: false; errorCode: NotificationErrorCode }>;
  /**
   * Checks a code against one verification, by its id, never by phone. `PENDING`: a wrong code.
   * `NOT_FOUND`: Verify no longer has it open (expired, used up, or its attempts spent).
   * `UNAVAILABLE`: Verify answered 5xx, timed out or couldn't be reached.
   */
  check(verificationSid: string, code: string): Promise<"APPROVED" | "PENDING" | "NOT_FOUND" | "UNAVAILABLE">;
}

export type PhoneVerifyProviderChoice =
  | { ok: true; provider: PhoneVerifyProvider; fake: boolean }
  | { ok: false; reason: "NOT_CONFIGURED" | "FAKE_BESIDE_TWILIO" | "FAKE_CODE_MISSING" };

type Env = Record<string, string | undefined>;

const TIMEOUT_MS = 5000;
const CODE = /^\d{6}$/;

/**
 * Which provider start and check use; anything but `ok` answers 503 PHONE_VERIFICATION_UNAVAILABLE.
 *
 * The fake can't open by accident. `NODE_ENV` can't gate it, since every deployed image runs with
 * `NODE_ENV=production`, and an unconfigured Verify never selects it (unlike the alert providers'
 * dev simulation), so a deployment that merely lacks credentials never accepts a known code:
 *
 * - (a) it needs `PHONE_VERIFY_FAKE=1` and the variable `SENTRY_ENVIRONMENT` itself set to
 *   `development` (dev's value in render.dev.yaml), not the environment Sentry computes;
 * - (b) with the opt-in set, any non-empty variable whose name starts with `TWILIO_` refuses it,
 *   and the refusal is reported, so a Twilio variable added later can't be missed;
 * - (e) its code comes from `PHONE_VERIFY_FAKE_CODE` (six digits): a literal would be public here.
 */
export function selectPhoneVerifyProvider(env: Env = process.env): PhoneVerifyProviderChoice {
  if (env.PHONE_VERIFY_FAKE === "1") {
    const twilioSet = Object.keys(env).some((name) => name.startsWith("TWILIO_") && Boolean(env[name]));
    if (twilioSet) {
      reportFakeBesideTwilio();
      return { ok: false, reason: "FAKE_BESIDE_TWILIO" };
    }
    if (env.SENTRY_ENVIRONMENT === "development") {
      const code = env.PHONE_VERIFY_FAKE_CODE;
      if (!code || !CODE.test(code)) return { ok: false, reason: "FAKE_CODE_MISSING" };
      return { ok: true, provider: fakeProvider(code), fake: true };
    }
  }
  const serviceSid = env.TWILIO_VERIFY_SERVICE_SID;
  const accountSid = env.TWILIO_ACCOUNT_SID;
  const keySid = env.TWILIO_API_KEY_SID;
  const keySecret = env.TWILIO_API_KEY_SECRET;
  if (serviceSid && accountSid && keySid && keySecret) {
    return { ok: true, provider: twilioVerify({ serviceSid, keySid, keySecret }), fake: false };
  }
  return { ok: false, reason: "NOT_CONFIGURED" };
}

/** Phone verification can run: `GET /auth/me` answers it as `alerts.phoneVerification`. */
export function isPhoneVerificationConfigured(env: Env = process.env): boolean {
  return selectPhoneVerifyProvider(env).ok;
}

let fakeBesideTwilioReported = false;

/** Once per process: the opt-in next to Twilio means a dev setting reached a real deployment. */
function reportFakeBesideTwilio(): void {
  if (fakeBesideTwilioReported) return;
  fakeBesideTwilioReported = true;
  console.error("[phone-verify] PHONE_VERIFY_FAKE is set beside Twilio variables; phone verification is refused");
  Sentry.captureMessage("Fake phone verification set beside Twilio", {
    level: "error",
    fingerprint: ["phone-verify-fake-beside-twilio"],
  });
}

/** Test-only: forget the once-per-process report. */
export function resetVerifyProviderStateForTests(): void {
  fakeBesideTwilioReported = false;
}

/** The dev fake: sends nothing, logs no phone, approves only `PHONE_VERIFY_FAKE_CODE`. */
function fakeProvider(code: string): PhoneVerifyProvider {
  return {
    async start() {
      return { ok: true, verificationSid: `VEfake${randomBytes(12).toString("hex")}` };
    },
    async check(_verificationSid, submitted) {
      return submitted === code ? "APPROVED" : "PENDING";
    },
  };
}

/**
 * Twilio Verify with the Restricted API Key (QM-213), never the account's Auth Token. The service
 * (`VA...`) holds the settings: 6 digits, 10 minutes, 5 checks, Fraud Guard, India only.
 */
function twilioVerify(config: { serviceSid: string; keySid: string; keySecret: string }): PhoneVerifyProvider {
  const base = `https://verify.twilio.com/v2/Services/${encodeURIComponent(config.serviceSid)}`;
  const post = (path: string, form: Record<string, string>) =>
    fetch(`${base}/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.keySid}:${config.keySecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  return {
    async start(phone) {
      // The last check before a number leaves the server, as for alerts (QM-213).
      if (!isAllowedTextDestination(phone)) throw new Error("Verification codes go only to Indian mobile numbers");
      const res = await post("Verifications", { To: phone, Channel: "sms" });
      if (!res.ok) {
        console.warn(`[phone-verify] Verify answered HTTP ${res.status} to a start`);
        return { ok: false, errorCode: httpErrorCode(res.status) };
      }
      const json = (await res.json()) as { sid?: unknown };
      if (typeof json.sid !== "string" || !json.sid) return { ok: false, errorCode: "SEND_FAILED" };
      return { ok: true, verificationSid: json.sid };
    },

    async check(verificationSid, code) {
      let res: Response;
      try {
        res = await post("VerificationCheck", { VerificationSid: verificationSid, Code: code });
      } catch {
        return "UNAVAILABLE";
      }
      if (res.status >= 500) {
        console.warn(`[phone-verify] Verify answered HTTP ${res.status} to a check`);
        return "UNAVAILABLE";
      }
      // 404: expired, approved or cancelled; 429 (60202): its attempts are spent. Either way it
      // can't be approved any more. Any other 4xx (401/403: the key lacks Verify permission) is our
      // fault, not the visitor's code: answered as unavailable, never as a wrong code.
      if (res.status === 404 || res.status === 429) return "NOT_FOUND";
      if (!res.ok) {
        console.warn(`[phone-verify] Verify answered HTTP ${res.status} to a check`);
        return "UNAVAILABLE";
      }
      let status: unknown;
      try {
        status = ((await res.json()) as { status?: unknown }).status;
      } catch {
        return "UNAVAILABLE";
      }
      if (status === "approved") return "APPROVED";
      return status === "pending" ? "PENDING" : "NOT_FOUND";
    },
  };
}
