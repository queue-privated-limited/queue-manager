import { describe, expect, it } from "vitest";
import { buttonA11y } from "./buttonA11y";

// QM-94: TalkBack kept announcing "busy" after a button's first loading cycle, because the
// label was left undefined and Android only rewrites the description when it is non-empty.
describe("buttonA11y", () => {
  it("names an idle button by its visible label and says it is not busy", () => {
    expect(buttonA11y({ label: "Sign in", loading: false, disabled: false })).toEqual({
      accessibilityLabel: "Sign in",
      accessibilityState: { disabled: false, busy: false },
    });
  });

  it("uses the loading label and busy state while loading", () => {
    expect(buttonA11y({ label: "Save phone", loadingLabel: "Saving...", loading: true, disabled: false })).toEqual({
      accessibilityLabel: "Saving...",
      accessibilityState: { disabled: true, busy: true },
    });
  });

  it("keeps the name while loading when there is no loading label", () => {
    const a11y = buttonA11y({ label: "Start", accessibilityLabel: "Start token 3", loading: true, disabled: false });
    expect(a11y.accessibilityLabel).toBe("Start token 3");
    expect(a11y.accessibilityState.busy).toBe(true);
  });

  it("returns to the name, not busy, after a loading cycle", () => {
    const base = { label: "Call next", loadingLabel: "Calling...", disabled: false };
    const before = buttonA11y({ ...base, loading: false });
    expect(buttonA11y({ ...base, loading: true }).accessibilityLabel).toBe("Calling...");
    expect(buttonA11y({ ...base, loading: false })).toEqual(before);
    expect(before).toEqual({ accessibilityLabel: "Call next", accessibilityState: { disabled: false, busy: false } });
  });

  it("keeps an explicit accessibility label in both states, even with a loading label", () => {
    const row = { label: "Remove", accessibilityLabel: "Remove Asha", loadingLabel: "Removing...", disabled: false };
    expect(buttonA11y({ ...row, loading: false }).accessibilityLabel).toBe("Remove Asha");
    expect(buttonA11y({ ...row, loading: true })).toEqual({
      accessibilityLabel: "Remove Asha",
      accessibilityState: { disabled: true, busy: true },
    });
  });

  // QM-210: Android moves keyboard focus off a view told it is disabled.
  it("is busy but not disabled while it works and must keep keyboard focus", () => {
    for (const state of [{ loading: true, disabled: false }, { loading: false, disabled: true }, { loading: true, disabled: true }]) {
      expect(buttonA11y({ label: "Start", ...state, keepsFocus: true }).accessibilityState).toEqual({ disabled: false, busy: true });
    }
  });

  it("always sets a label and both states, never undefined", () => {
    for (const loading of [false, true]) {
      for (const disabled of [false, true]) {
        const a11y = buttonA11y({ label: "Send reset link", loading, disabled });
        expect(a11y.accessibilityLabel).toBe("Send reset link");
        expect(a11y.accessibilityState).toEqual({ disabled: disabled || loading, busy: loading });
      }
    }
  });
});
