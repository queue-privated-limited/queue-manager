import { describe, expect, it } from "vitest";
import { httpErrorCode, thrownErrorCode, thrownErrorFacts, toNotificationErrorCode } from "./errorCodes";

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

  it("keeps only an error's class name and a system code, never its text", () => {
    const cause = Object.assign(new Error("connect ECONNREFUSED 10.0.0.7:443"), { code: "ECONNREFUSED" });
    expect(thrownErrorFacts(new TypeError("fetch failed", { cause }))).toEqual({
      errorName: "TypeError",
      systemCode: "ECONNREFUSED",
    });
    expect(thrownErrorFacts(Object.assign(new Error("x"), { code: "UND_ERR_CONNECT_TIMEOUT" }))).toEqual({
      errorName: "Error",
      systemCode: "UND_ERR_CONNECT_TIMEOUT",
    });
    const odd = Object.assign(new Error("x"), { name: "Bearer abc", code: "sk-123 secret" });
    expect(thrownErrorFacts(odd)).toEqual({ errorName: "Unknown", systemCode: null });
    expect(thrownErrorFacts("a string")).toEqual({ errorName: "Unknown", systemCode: null });
    const hostile = new Proxy({}, { has: () => { throw new Error("boom"); } });
    expect(thrownErrorFacts(hostile)).toEqual({ errorName: "Unknown", systemCode: null });
  });
});
