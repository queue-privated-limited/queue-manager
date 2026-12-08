import { describe, expect, it } from "vitest";
import { firstShownError } from "./formErrors";

describe("firstShownError (QM-96)", () => {
  // The sign-up form: fields top to bottom, then the form error right above the button.
  const order = ["name", "email", "phone", "password", "organizationName", "_form"] as const;

  it("is null when nothing failed", () => {
    expect(firstShownError({}, order)).toBeNull();
  });

  it("picks the highest invalid field, not the first key set", () => {
    expect(firstShownError({ password: "Too short.", email: "Enter a valid email." }, order)).toBe("email");
  });

  it("picks the form error when no field failed, such as an email that already has an account", () => {
    expect(firstShownError({ _form: "An account with this email already exists." }, order)).toBe("_form");
  });

  it("ignores empty messages", () => {
    expect(firstShownError({ name: "", email: null, phone: undefined, password: "Too short." }, order)).toBe("password");
  });

  it("ignores keys the form doesn't show", () => {
    expect(firstShownError({ role: "Pick one." }, order)).toBeNull();
  });
});
