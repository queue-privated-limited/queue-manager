import { describe, expect, it } from "vitest";
import {
  firstParam,
  forgotPasswordOutcome,
  resetPasswordError,
  setPasswordCopy,
  unusableLinkHelp,
  validateNewPassword,
} from "./resetPassword";

// QM-56: the screen the emailed link opens.
describe("validateNewPassword", () => {
  it("needs a token from the link", () => {
    expect(validateNewPassword(undefined, "Password123", "Password123")).toEqual({
      form: "This reset link is incomplete. Request a new one.",
    });
  });

  it("checks length and that both entries match", () => {
    const token = "a".repeat(64);
    expect(validateNewPassword(token, "short", "short")).toEqual({ password: "Use at least 8 characters." });
    // Too short and too common at once: the length rule comes first.
    expect(validateNewPassword(token, "1234", "1234")).toEqual({ password: "Use at least 8 characters." });
    // QM-100: a guessable password says why, before any request is made.
    expect(validateNewPassword(token, "12345678", "12345678")).toEqual({
      password: "This password is too easy to guess. Try a few unrelated words, or a longer phrase.",
    });
    expect(resetPasswordError(400, "PASSWORD_BREACHED")).toMatch(/appeared in a data breach/);
    expect(validateNewPassword(token, "tiffin-monsoon-7", "tiffin-monsoon-8")).toEqual({ confirm: "The passwords don't match." });
    expect(validateNewPassword(token, "tiffin-monsoon-7", "tiffin-monsoon-7")).toEqual({});
  });
});

describe("forgotPasswordOutcome", () => {
  // QM-56 review: only a 200 may say a link was sent.
  it("claims a link was sent only for a 200", () => {
    expect(forgotPasswordOutcome(200)).toEqual({
      ok: true,
      text: "If an account exists for that email, we've sent a reset link. Check your inbox.",
    });
    expect(forgotPasswordOutcome(429)).toEqual({ ok: false, text: "Too many requests. Wait a minute, then try again." });
    expect(forgotPasswordOutcome(500).ok).toBe(false);
    expect(forgotPasswordOutcome(400).text).not.toMatch(/sent/);
  });
});

describe("firstParam", () => {
  it("takes the first value when a link repeats the token", () => {
    expect(firstParam(["a", "b"])).toBe("a");
    expect(firstParam("a")).toBe("a");
    expect(firstParam(undefined)).toBeUndefined();
  });
});

describe("resetPasswordError", () => {
  it("maps API failures to app copy", () => {
    expect(resetPasswordError(400, "INVALID_RESET_TOKEN")).toMatch(/expired or was already used/);
    expect(resetPasswordError(429, "RATE_LIMITED")).toMatch(/Too many attempts/);
    expect(resetPasswordError(500, undefined)).toMatch(/Couldn't reset/);
  });
});

// QM-67: an invited operator sets a first password on the same screen.
describe("set-password wording for an operator invite", () => {
  it("talks about setting a password, not changing one", () => {
    expect(setPasswordCopy(true).title).toBe("Set your password");
    expect(setPasswordCopy(true).done).not.toMatch(/changed|signed out/);
    expect(setPasswordCopy(false).title).toBe("Choose a new password");
  });

  it("tells an invitee with a dead link to ask the clinic for a new one", () => {
    expect(resetPasswordError(400, "INVALID_RESET_TOKEN", true)).toMatch(/Ask the clinic to send a new one/);
    expect(unusableLinkHelp(true).action).toBe("Email me a link");
    expect(unusableLinkHelp(false).action).toBe("Request a new link");
  });
});
