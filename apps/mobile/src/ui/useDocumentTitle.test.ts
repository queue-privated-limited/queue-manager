import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

import { APP_NAME, formatDocumentTitle } from "./useDocumentTitle";

describe("formatDocumentTitle", () => {
  it("suffixes the screen title with the app name", () => {
    expect(formatDocumentTitle("Sign In")).toBe(`Sign In · ${APP_NAME}`);
  });

  it("falls back to the app name for empty or app-named titles", () => {
    expect(formatDocumentTitle(undefined)).toBe(APP_NAME);
    expect(formatDocumentTitle("  ")).toBe(APP_NAME);
    expect(formatDocumentTitle(APP_NAME)).toBe(APP_NAME);
  });
});
