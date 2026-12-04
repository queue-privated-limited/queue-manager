import { describe, expect, it } from "vitest";
import { LoginRequestSchema } from "@qm/shared";
import { fieldErrors } from "./fieldErrors";

// QM-53: validation errors show next to the field that caused them.
describe("fieldErrors", () => {
  it("maps the first issue per field, keyed by field name", () => {
    const res = LoginRequestSchema.safeParse({ email: "nope", password: "" });
    expect(res.success).toBe(false);
    if (!res.success) {
      const errors = fieldErrors(res.error.issues);
      expect(Object.keys(errors).sort()).toEqual(["email", "password"]);
      expect(errors.email).toBeTruthy();
    }
  });

  it("puts issues without a field path under _form", () => {
    expect(fieldErrors([{ path: [], message: "Something's off" }])).toEqual({ _form: "Something's off" });
  });

  it("keeps only the first message for a field", () => {
    expect(
      fieldErrors([
        { path: ["phone"], message: "first" },
        { path: ["phone"], message: "second" },
      ]),
    ).toEqual({ phone: "first" });
  });
});
