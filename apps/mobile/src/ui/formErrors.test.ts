import { describe, expect, it } from "vitest";
import { firstShownError, withoutFieldError } from "./formErrors";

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

describe("withoutFieldError (QM-114)", () => {
  it("drops the edited field's error and keeps the others", () => {
    const errors = { email: "Enter a valid email.", password: "Too short." };
    expect(withoutFieldError(errors, "email")).toEqual({ password: "Too short." });
  });

  it("keeps the form error: it describes the last attempt, not this field", () => {
    const errors = { phone: "Enter a valid phone number.", _form: "Couldn't create your account." };
    expect(withoutFieldError(errors, "phone")).toEqual({ _form: "Couldn't create your account." });
  });

  it("returns the same object when the field has no error, so typing doesn't re-render the form", () => {
    // Typed as forms type them: every field optional.
    const errors: Partial<Record<"email" | "password", string>> = { password: "Too short." };
    expect(withoutFieldError(errors, "email")).toBe(errors);
    const none: Partial<Record<"email", string>> = {};
    expect(withoutFieldError(none, "email")).toBe(none);
  });

  it("doesn't change the object it was given", () => {
    const errors = { email: "Enter a valid email." };
    withoutFieldError(errors, "email");
    expect(errors).toEqual({ email: "Enter a valid email." });
  });
});
