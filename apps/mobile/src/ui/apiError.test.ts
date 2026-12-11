import { describe, expect, it } from "vitest";
import { readApiError, readApiErrorMessage } from "./apiError";

const response = (body: unknown) => ({ json: async () => body }) as unknown as Response;

describe("readApiError", () => {
  it("reads the API's code and message", async () => {
    expect(await readApiError(response({ error: { code: "LOCATION_NOT_FOUND", message: "Service location not found" } }), "x")).toEqual({
      code: "LOCATION_NOT_FOUND",
      message: "Service location not found",
    });
  });

  it("falls back when the body isn't the API's", async () => {
    expect(await readApiError(response(null), "Could not call next token.")).toEqual({ code: null, message: "Could not call next token." });
    expect(await readApiError(response({ error: { code: 7 } }), "fallback")).toEqual({ code: null, message: "fallback" });
    const broken = { json: async () => Promise.reject(new SyntaxError("not json")) } as unknown as Response;
    expect(await readApiError(broken, "fallback")).toEqual({ code: null, message: "fallback" });
  });

  it("gives just the message through readApiErrorMessage", async () => {
    expect(await readApiErrorMessage(response({ error: { message: "Nope" } }), "fallback")).toBe("Nope");
  });
});
