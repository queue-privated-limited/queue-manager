import { describe, expect, it } from "vitest";
import { DESK_SHORTCUTS, isTypingTarget, shortcutFor } from "./deskShortcuts";

// QM-73: single-key desk shortcuts on the web.
describe("shortcutFor", () => {
  const body = { tagName: "BODY" };

  it("maps each listed key to its action", () => {
    expect(shortcutFor({ key: "n", target: body })).toBe("callNext");
    expect(shortcutFor({ key: "s", target: body })).toBe("start");
    expect(shortcutFor({ key: "c", target: body })).toBe("complete");
    expect(shortcutFor({ key: "x", target: body })).toBe("noShow");
    expect(shortcutFor({ key: "u", target: body })).toBe("undo");
    expect(shortcutFor({ key: "w", target: body })).toBe("walkIn");
    expect(shortcutFor({ key: "r", target: body })).toBe("refresh");
    expect(shortcutFor({ key: "m", target: body })).toBe("toggleChime");
    expect(shortcutFor({ key: "Escape", target: body })).toBe("escape");
  });

  it("ignores case, so Shift and Caps Lock don't matter", () => {
    expect(shortcutFor({ key: "N", target: body })).toBe("callNext");
  });

  it("reads ? as typed (Shift+/ on most layouts)", () => {
    expect(shortcutFor({ key: "?", target: body })).toBe("toggleHelp");
    expect(shortcutFor({ key: "/", target: body })).toBeNull();
  });

  it("leaves browser and screen reader keys alone", () => {
    for (const key of ["/", "'", "F6", " ", "Enter", "Tab", "ArrowDown", "q"]) {
      expect(shortcutFor({ key, target: body })).toBeNull();
    }
  });

  it("does nothing with Ctrl, Cmd or Alt held, or on a held-down key", () => {
    expect(shortcutFor({ key: "r", ctrlKey: true, target: body })).toBeNull();
    expect(shortcutFor({ key: "r", metaKey: true, target: body })).toBeNull();
    expect(shortcutFor({ key: "n", altKey: true, target: body })).toBeNull();
    expect(shortcutFor({ key: "n", repeat: true, target: body })).toBeNull();
    expect(shortcutFor({ key: "Escape", ctrlKey: true, target: body })).toBeNull();
  });

  it("does nothing while the operator types in a field, except Esc", () => {
    const fields = [
      { tagName: "INPUT", type: "text" },
      { tagName: "input" },
      { tagName: "INPUT", type: "tel" },
      { tagName: "TEXTAREA" },
      { tagName: "SELECT" },
      { tagName: "DIV", isContentEditable: true },
    ];
    for (const target of fields) {
      expect(shortcutFor({ key: "n", target })).toBeNull();
      expect(shortcutFor({ key: "?", target })).toBeNull();
      expect(shortcutFor({ key: "Escape", target })).toBe("escape");
    }
  });

  it("still works on a focused switch or button", () => {
    expect(shortcutFor({ key: "n", target: { tagName: "INPUT", type: "checkbox" } })).toBe("callNext");
    expect(shortcutFor({ key: "n", target: { tagName: "BUTTON" } })).toBe("callNext");
    expect(shortcutFor({ key: "n" })).toBe("callNext");
  });
});

describe("isTypingTarget", () => {
  it("is false for nothing or a non-element", () => {
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget("INPUT")).toBe(false);
  });
});

describe("DESK_SHORTCUTS", () => {
  it("has no Remove key: removing keeps its confirmation", () => {
    expect(DESK_SHORTCUTS.map((s) => s.key)).toEqual(["N", "S", "C", "X", "U", "W", "R", "M", "?"]);
  });
});
