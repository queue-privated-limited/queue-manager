import { describe, expect, it } from "vitest";
import { httpErrorCode, thrownErrorCode, toNotificationErrorCode } from "./errorCodes";

// QM-151: the visitor and staff only ever see one of the fixed codes.
describe("notification error codes", () => {
  it("passes fixed codes through and maps an older row's HTTP code by its class", () => {
    expect(toNotificationErrorCode("SMS_PROVIDER_NOT_CONFIGURED")).toBe("SMS_PROVIDER_NOT_CONFIGURED");
    expect(toNotificationErrorCode("PROVIDER_TIMEOUT")).toBe("PROVIDER_TIMEOUT");
    expect(toNotificationErrorCode("TWILIO_HTTP_429")).toBe("PROVIDER_REJECTED");
    expect(toNotificationErrorCode("PUSH_HTTP_503")).toBe("PROVIDER_UNAVAILABLE");
  });

  it("turns any other text, or none, into SEND_FAILED", () => {
    for (const value of ["DISPATCH_ERROR", "fetch failed https://a:b@x.example/y", "TWILIO_HTTP_401 extra", "", undefined, null]) {
      expect(toNotificationErrorCode(value)).toBe("SEND_FAILED");
    }
  });

  it("classifies HTTP statuses and thrown errors", () => {
    expect(httpErrorCode(401)).toBe("PROVIDER_REJECTED");
    expect(httpErrorCode(500)).toBe("PROVIDER_UNAVAILABLE");
    expect(httpErrorCode(302)).toBe("PROVIDER_UNAVAILABLE");
    expect(thrownErrorCode(new DOMException("timed out", "TimeoutError"))).toBe("PROVIDER_TIMEOUT");
    expect(thrownErrorCode(new DOMException("aborted", "AbortError"))).toBe("PROVIDER_TIMEOUT");
    expect(thrownErrorCode(new Error("ECONNREFUSED"))).toBe("SEND_FAILED");
    expect(thrownErrorCode("not an error")).toBe("SEND_FAILED");
  });
});
