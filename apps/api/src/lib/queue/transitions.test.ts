import { describe, expect, it } from "vitest";
import { BRING_BACK_WINDOW_MS, checkDeskTransition, isDeskCall, isDeskReversal, UNDO_COMPLETE_WINDOW_MS } from "./transitions";

// QM-68: only a Start on a waiting ticket calls the visitor and signals them.
describe("isDeskCall", () => {
  it("is a call from WAITING or NOTIFIED to IN_PROGRESS", () => {
    expect(isDeskCall("WAITING", "IN_PROGRESS")).toBe(true);
    expect(isDeskCall("NOTIFIED", "IN_PROGRESS")).toBe(true);
  });

  it("is not a call when reopening a visit or undoing a no-show, or for any other move", () => {
    expect(isDeskCall("COMPLETED", "IN_PROGRESS")).toBe(false);
    expect(isDeskCall("NO_SHOW", "IN_PROGRESS")).toBe(false);
    expect(isDeskCall("IN_PROGRESS", "WAITING")).toBe(false);
    expect(isDeskCall("WAITING", "NO_SHOW")).toBe(false);
  });
});

const today = new Date("2026-12-07T00:00:00.000Z");
const yesterday = new Date("2026-12-06T00:00:00.000Z");
const now = new Date("2026-12-07T06:00:00.000Z");
const ctx = (over: Partial<Parameters<typeof checkDeskTransition>[2]> = {}) => ({
  queueDate: today,
  locationToday: today,
  completedAt: null as Date | null,
  missedAt: null as Date | null,
  placement: "original" as "original" | "end",
  now,
  ...over,
});

describe("checkDeskTransition", () => {
  it("allows the normal desk flow", () => {
    expect(checkDeskTransition("WAITING", "IN_PROGRESS", ctx())).toEqual({ ok: true });
    expect(checkDeskTransition("NOTIFIED", "NO_SHOW", ctx())).toEqual({ ok: true });
    expect(checkDeskTransition("IN_PROGRESS", "COMPLETED", ctx())).toEqual({ ok: true });
  });

  // QM-64: mistakes at the desk can be undone, but only within the same queue day.
  it("allows undo: back to waiting from in progress or a no-show, the same day", () => {
    expect(checkDeskTransition("IN_PROGRESS", "WAITING", ctx())).toEqual({ ok: true });
    expect(checkDeskTransition("NO_SHOW", "WAITING", ctx({ missedAt: now }))).toEqual({ ok: true });
  });

  // Undo of a no-show taken while the patient was being seen puts them back where they were.
  it("allows undoing a no-show straight back to in progress, the same day", () => {
    expect(checkDeskTransition("NO_SHOW", "IN_PROGRESS", ctx({ missedAt: now }))).toEqual({ ok: true });
  });

  // Fairness: a returning patient gets their original place only within the grace period;
  // after that they join the end of the line.
  it("restores the original place only within the bring-back window", () => {
    expect(BRING_BACK_WINDOW_MS).toBe(30 * 60_000);
    const late = new Date(now.getTime() - BRING_BACK_WINDOW_MS - 1);
    expect(checkDeskTransition("NO_SHOW", "WAITING", ctx({ missedAt: late }))).toEqual({
      ok: false,
      code: "BRING_BACK_WINDOW_PASSED",
    });
    expect(checkDeskTransition("NO_SHOW", "WAITING", ctx({ missedAt: late, placement: "end" }))).toEqual({ ok: true });
  });

  it("names the reversals in one place", () => {
    expect(isDeskReversal("NO_SHOW", "WAITING")).toBe(true);
    expect(isDeskReversal("NO_SHOW", "IN_PROGRESS")).toBe(true);
    expect(isDeskReversal("WAITING", "IN_PROGRESS")).toBe(false);
  });

  it("refuses to reopen anything from an earlier queue day", () => {
    expect(checkDeskTransition("NO_SHOW", "WAITING", ctx({ queueDate: yesterday, missedAt: now }))).toEqual({
      ok: false,
      code: "NOT_TODAY",
    });
  });

  it("allows reopening a completed visit only within the undo window", () => {
    const justNow = new Date(now.getTime() - 60_000);
    const tooLate = new Date(now.getTime() - UNDO_COMPLETE_WINDOW_MS - 1);
    expect(UNDO_COMPLETE_WINDOW_MS).toBe(10 * 60_000);
    expect(checkDeskTransition("COMPLETED", "IN_PROGRESS", ctx({ completedAt: justNow }))).toEqual({ ok: true });
    expect(checkDeskTransition("COMPLETED", "IN_PROGRESS", ctx({ completedAt: tooLate }))).toEqual({
      ok: false,
      code: "UNDO_WINDOW_PASSED",
    });
  });

  it("lets staff remove an entry made by mistake while it's still active", () => {
    for (const from of ["WAITING", "NOTIFIED", "IN_PROGRESS"] as const) {
      expect(checkDeskTransition(from, "CANCELLED", ctx())).toEqual({ ok: true });
    }
    expect(checkDeskTransition("COMPLETED", "CANCELLED", ctx())).toMatchObject({ ok: false });
  });

  it("keeps terminal states terminal otherwise", () => {
    for (const from of ["CANCELLED", "EXPIRED"] as const) {
      expect(checkDeskTransition(from, "WAITING", ctx())).toMatchObject({ ok: false, code: "INVALID_TRANSITION" });
    }
    expect(checkDeskTransition("WAITING", "COMPLETED", ctx())).toMatchObject({ ok: false, code: "INVALID_TRANSITION" });
  });
});
