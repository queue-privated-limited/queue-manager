import { describe, expect, it } from "vitest";
import { checkEmailCopy, confirmPasswordError, isIncompleteToken, loginErrorMessage, resendOutcome, verifyEmailOutcome } from "./verifyEmail";

describe("sign-up confirmation copy (QM-112)", () => {
  it("names the address and the 24 hours, after sign-up and after a refused sign-in", () => {
    const fresh = checkEmailCopy("asha@example.com", false);
    expect(fresh.title).toBe("Check your email");
    expect(fresh.body).toContain("asha@example.com");
    expect(fresh.body).toMatch(/create your account/);
    expect(fresh.hint).toMatch(/within 24 hours of signing up/);
    expect(checkEmailCopy("asha@example.com", true).body).toMatch(/before you sign in/);
  });

  it("says a new link may be on its way only for a 200", () => {
    expect(resendOutcome(200)).toMatchObject({ ok: true });
    expect(resendOutcome(200).text).toMatch(/Earlier links no longer work/);
    expect(resendOutcome(429)).toMatchObject({ ok: false, text: expect.stringMatching(/Wait a minute/) });
    expect(resendOutcome(500).ok).toBe(false);
  });

  it("tells the person what to do next for each kind of unusable link", () => {
    expect(verifyEmailOutcome(200, undefined)).toMatchObject({ ok: true, action: { href: "/login" } });
    expect(verifyEmailOutcome(400, "VERIFICATION_LINK_USED")).toMatchObject({ ok: false, action: { href: "/login" }, retry: false });
    expect(verifyEmailOutcome(400, "VERIFICATION_LINK_EXPIRED")).toMatchObject({ action: { href: "/register" }, retry: false });
    expect(verifyEmailOutcome(400, "VERIFICATION_LINK_EXPIRED").text).toMatch(/expired/);
    expect(verifyEmailOutcome(400, "VERIFICATION_LINK_INVALID").text).toMatch(/latest email/);
    expect(verifyEmailOutcome(409, "EMAIL_EXISTS")).toMatchObject({ action: { href: "/forgot-password" } });
  });

  it("asks for the sign-up password again when it doesn't match, keeping the form (security review)", () => {
    expect(verifyEmailOutcome(400, "VERIFICATION_PASSWORD_MISMATCH")).toMatchObject({ ok: false, retry: true, action: null });
    expect(verifyEmailOutcome(400, "VERIFICATION_PASSWORD_MISMATCH").text).toMatch(/password you chose/);
    expect(confirmPasswordError("")).toMatch(/Enter the password/);
    expect(confirmPasswordError("anything")).toBeNull();
  });

  it("offers to try the same link again only for a network or server problem or a limit", () => {
    expect(verifyEmailOutcome(429, "RATE_LIMITED")).toMatchObject({ ok: false, retry: true, action: null });
    expect(verifyEmailOutcome(503, undefined)).toMatchObject({ ok: false, retry: true });
  });

  it("treats a missing or cut-short token as an incomplete link", () => {
    expect(isIncompleteToken(undefined)).toBe(true);
    expect(isIncompleteToken("abc")).toBe(true);
    expect(isIncompleteToken("a".repeat(64))).toBe(false);
  });

  it("keeps sign-in's messages, and doesn't call a server error a wrong password", () => {
    expect(loginErrorMessage(401)).toMatch(/don't match/);
    expect(loginErrorMessage(429)).toMatch(/Too many attempts/);
    expect(loginErrorMessage(500)).toMatch(/problem on our side/);
  });
});
