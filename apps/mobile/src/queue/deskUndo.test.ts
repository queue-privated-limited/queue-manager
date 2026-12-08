import { describe, expect, it } from "vitest";
import {
  bringBackPlacement,
  BRING_BACK_MINUTES,
  revealUndoNow,
  undoAnchor,
  undoFor,
  undoSlot,
  UNDO_SECONDS,
} from "./deskUndo";

// QM-64: every quick desk action can be taken back for a few seconds.
describe("undoFor", () => {
  it("offers the reverse of each desk action", () => {
    expect(undoFor("WAITING", "IN_PROGRESS", 7)).toEqual({ target: "WAITING", message: "Token 7 started." });
    expect(undoFor("NOTIFIED", "IN_PROGRESS", 7)).toEqual({ target: "WAITING", message: "Token 7 started." });
    expect(undoFor("IN_PROGRESS", "COMPLETED", 7)).toEqual({ target: "IN_PROGRESS", message: "Token 7 completed." });
    expect(undoFor("WAITING", "NO_SHOW", 7)).toEqual({ target: "WAITING", message: "Token 7 marked as missed." });
    // Marked missed mid-visit: undo returns them to the provider, not to the line.
    expect(undoFor("IN_PROGRESS", "NO_SHOW", 7)).toEqual({ target: "IN_PROGRESS", message: "Token 7 marked as missed." });
  });

  it("offers no undo where there's nothing quick to undo", () => {
    expect(undoFor("WAITING", "CANCELLED", 7)).toBeNull(); // removal is confirmed up front instead
    expect(undoFor("NO_SHOW", "WAITING", 7)).toBeNull(); // bringing someone back
  });

  it("keeps the undo window short", () => {
    expect(UNDO_SECONDS).toBe(10);
  });
});

describe("bringBackPlacement", () => {
  const now = new Date("2026-12-07T06:00:00.000Z");
  it("keeps the original place within the grace period, then the end of the line", () => {
    expect(BRING_BACK_MINUTES).toBe(30);
    expect(bringBackPlacement("2026-12-07T05:31:00.000Z", now)).toBe("original");
    expect(bringBackPlacement("2026-12-07T05:30:00.000Z", now)).toBe("original");
    expect(bringBackPlacement("2026-12-07T05:29:00.000Z", now)).toBe("end");
  });
});

// QM-95: the Undo bar shows where the action was taken, not above a list scrolled out of view.
describe("undoSlot", () => {
  const before = ["a", "b", "c", "d"];

  it("records the row above the acted-on row and its index", () => {
    expect(undoAnchor(before, "c")).toEqual({ afterId: "b", index: 2 });
    expect(undoAnchor(before, "a")).toEqual({ afterId: null, index: 0 });
    expect(undoAnchor(before, "zz")).toEqual({ afterId: null, index: 0 });
  });

  it("sits right below the row while it is still listed", () => {
    expect(undoSlot(before, "c", undoAnchor(before, "c"))).toBe(3);
    // A started visit stays listed: the bar follows the row if a refresh moves it.
    expect(undoSlot(["c", "a", "b", "d"], "c", undoAnchor(before, "c"))).toBe(1);
  });

  it("takes the row's place once it has left the list", () => {
    expect(undoSlot(["a", "b", "d"], "c", undoAnchor(before, "c"))).toBe(2); // below b, above d
    expect(undoSlot(["b", "c", "d"], "a", undoAnchor(before, "a"))).toBe(0); // it was first
    expect(undoSlot(["a", "b", "c"], "d", undoAnchor(before, "d"))).toBe(3); // it was last
  });

  it("follows the row above when others join or leave meanwhile", () => {
    expect(undoSlot(["x", "a", "b", "d"], "c", undoAnchor(before, "c"))).toBe(3); // still below b
    expect(undoSlot(["b", "d"], "c", undoAnchor(before, "c"))).toBe(1);
  });

  it("keeps the old position when the row above has gone too", () => {
    expect(undoSlot(["a", "d", "e"], "c", undoAnchor(before, "c"))).toBe(2);
    expect(undoSlot(["a"], "d", undoAnchor(before, "d"))).toBe(1); // never past the end
  });
});

describe("revealUndoNow", () => {
  it("keeps revealing while the action's own refresh may still move the bar", () => {
    expect(revealUndoNow(true, false)).toBe(true);
    expect(revealUndoNow(true, true)).toBe(true); // an Undo in flight from the bar
  });

  it("reveals once more after settling, in the bar's final place", () => {
    expect(revealUndoNow(false, false)).toBe(true);
  });

  it("then leaves the screen alone when live refreshes move the bar", () => {
    expect(revealUndoNow(false, true)).toBe(false);
  });
});
