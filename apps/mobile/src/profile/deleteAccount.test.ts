import { describe, expect, it } from "vitest";
import { canSelfDelete, deleteAccountError } from "./deleteAccount";

// QM-50: who can delete themselves in the app, and the copy for each failure.
describe("canSelfDelete", () => {
  it("lets visitors and front-desk staff delete themselves, not clinic owners", () => {
    expect(canSelfDelete("USER")).toBe(true);
    expect(canSelfDelete("OPERATOR")).toBe(true);
    expect(canSelfDelete("SERVICE_PROVIDER")).toBe(false);
  });
});

describe("deleteAccountError", () => {
  it("maps API failures to plain app copy", () => {
    expect(deleteAccountError(403, "PASSWORD_INCORRECT")).toMatch(/password isn't right/);
    expect(deleteAccountError(403, "OWNER_DELETION_BY_EMAIL")).toMatch(/email/i);
    expect(deleteAccountError(429, "RATE_LIMITED")).toMatch(/15 minutes/);
    expect(deleteAccountError(401, "UNAUTHORIZED")).toMatch(/sign in again/i);
    expect(deleteAccountError(500, undefined)).toMatch(/couldn't delete/i);
  });
});
