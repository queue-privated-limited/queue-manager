import { describe, expect, it } from "vitest";
import { checkFailure, resendLabel, retryAfterText, sendLabel, startFailure, verifyStatusText } from "./phoneVerify";

// QM-214: what Profile's verify flow says for each answer (ADR-008 decision 10).
describe("phone verify messages", () => {
  it("says how long to wait, from the API's retryAfterSeconds", () => {
    expect(retryAfterText({ retryAfterSeconds: 1 })).toBe("1 second");
    expect(retryAfterText({ retryAfterSeconds: 40 })).toBe("40 seconds");
    expect(retryAfterText({ retryAfterSeconds: 60 })).toBe("1 minute");
    expect(retryAfterText({ retryAfterSeconds: 61 })).toBe("2 minutes");
    expect(retryAfterText({ retryAfterSeconds: 3600 })).toBe("60 minutes");
    expect(retryAfterText({ retryAfterSeconds: 7201 })).toBe("3 hours");
    // No usable value: a generic wait.
    expect(retryAfterText(undefined)).toBe("a while");
    expect(retryAfterText({ retryAfterSeconds: "soon" })).toBe("a while");
  });

  it("explains a refused start", () => {
    expect(startFailure({ status: 429, code: "RATE_LIMITED", message: "x", details: { retryAfterSeconds: 40 } })).toBe(
      "You've asked for a code recently. Try again in 40 seconds.",
    );
    expect(startFailure({ status: 503, code: "PHONE_VERIFICATION_UNAVAILABLE", message: "x" })).toBe(
      "Phone verification isn't available right now. Try again later.",
    );
    expect(startFailure({ status: 400, code: "VALIDATION_ERROR", message: "x" })).toBe("Enter an Indian mobile number.");
    expect(startFailure({ status: 500, code: null, message: "" })).toBe("Couldn't send a code. Try again.");
  });

  it("explains a refused check", () => {
    expect(checkFailure({ status: 400, code: "PHONE_CODE_INCORRECT", message: "x" })).toBe("That code isn't right. Check it and try again.");
    expect(checkFailure({ status: 400, code: "PHONE_CODE_EXPIRED", message: "x" })).toBe(
      "That code has expired or can't be used any more. Ask for a new code.",
    );
    expect(checkFailure({ status: 429, code: "RATE_LIMITED", message: "x", details: { retryAfterSeconds: 600 } })).toBe(
      "Too many tries. Try again in 10 minutes.",
    );
    expect(checkFailure({ status: 503, code: "PHONE_VERIFICATION_UNAVAILABLE", message: "x" })).toBe(
      "Phone verification isn't available right now. Try again later.",
    );
    expect(checkFailure({ status: 500, code: null, message: "" })).toBe("Couldn't check the code. Try again.");
  });

  it("counts the resend button down", () => {
    expect(resendLabel(60)).toBe("Resend code in 60 s");
    expect(resendLabel(1)).toBe("Resend code in 1 s");
    expect(resendLabel(0)).toBe("Resend code");
    expect(sendLabel(12)).toBe("Send code in 12 s");
    expect(sendLabel(0)).toBe("Send code");
  });

  it("says whether the saved phone is verified", () => {
    expect(verifyStatusText({ phone: "+919876543210", phoneVerified: true })).toBe("Verified. Text alerts go to this number.");
    expect(verifyStatusText({ phone: "+919876543210", phoneVerified: false })).toBe(
      "Not verified yet. Verify it to get text alerts.",
    );
    expect(verifyStatusText({ phone: null, phoneVerified: false })).toBe("Add and verify your phone to get text alerts.");
    // An older API without the field: say nothing about it.
    expect(verifyStatusText({ phone: "+919876543210" })).toBeNull();
  });
});
