import { describe, expect, it } from "vitest";
import { readRefusal } from "../api/qmApi";
import { registerErrorMessage } from "./registerError";

describe("registerErrorMessage (QM-76)", () => {
  it("says the email is taken only when the API says so", () => {
    expect(registerErrorMessage(409, "EMAIL_EXISTS")).toMatch(/already exists/);
    for (const [status, code] of [[400, "VALIDATION_ERROR"], [500, "INTERNAL"], [502, undefined], [409, "OTHER"]] as const) {
      expect(registerErrorMessage(status, code)).not.toMatch(/already/);
    }
  });

  it("points people who are rate limited to sign-in and password reset", () => {
    expect(registerErrorMessage(429, "RATE_LIMITED")).toMatch(/sign in or reset your password/);
  });

  it("asks to check the form on a rejected field, and blames the server otherwise", () => {
    expect(registerErrorMessage(400, "VALIDATION_ERROR")).toMatch(/Check the form/);
    // QM-100: a breached password gets its own reason, not "check the form".
    expect(registerErrorMessage(400, "PASSWORD_BREACHED")).toMatch(/appeared in a data breach/);
    expect(registerErrorMessage(503, undefined)).toMatch(/problem on our side/);
  });
});

// The sign-up screen reads the code with the client's readRefusal (QM-189).
describe("the error code of a refused sign-up", () => {
  const readApiErrorCode = async (res: Response) => (await readRefusal(res)).code ?? undefined;

  it("reads the code from an API error body", async () => {
    const res = new Response(JSON.stringify({ error: { code: "EMAIL_EXISTS", message: "x" } }), { status: 409 });
    expect(await readApiErrorCode(res)).toBe("EMAIL_EXISTS");
  });

  it("gives undefined for a body that isn't JSON, like a proxy's error page", async () => {
    expect(await readApiErrorCode(new Response("<html>Bad gateway</html>", { status: 502 }))).toBeUndefined();
  });
});
