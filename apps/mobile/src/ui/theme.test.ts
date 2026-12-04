import { describe, expect, it } from "vitest";
import { colors, contrastRatio, nonTextPairs, textPairs } from "./theme";

// QM-52: every text/background pair the design system uses must meet WCAG AA (4.5:1).
describe("theme contrast", () => {
  it("computes WCAG contrast ratios", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
  });

  it.each(textPairs)("%s meets AA (≥4.5:1)", (_name, fg, bg) => {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  // WCAG 1.4.11: form-control boundaries and focus indicators need ≥3:1 against adjacent colours.
  it.each(nonTextPairs)("%s meets the 3:1 non-text minimum", (_name, fg, bg) => {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(3);
  });

  it("keeps the brand colours from the approved plan", () => {
    expect(colors.ink).toBe("#0f172a");
    expect(colors.teal).toBe("#2dd4bf");
  });
});
