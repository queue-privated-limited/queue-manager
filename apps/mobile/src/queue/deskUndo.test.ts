import { describe, expect, it } from "vitest";
import { bringBackPlacement, BRING_BACK_MINUTES, undoFor, UNDO_SECONDS } from "./deskUndo";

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
