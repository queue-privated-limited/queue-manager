import { describe, expect, it } from "vitest";
import { dayClosedNotice } from "./dayClosed";

const entry = (tokenNumber: number, status: string, queueDate: string, locationName = "Andheri West OPD") =>
  ({ tokenNumber, status, queueDate, locationName }) as never;

// QM-62: a ticket the clinic didn't reach before closing gets a clear explanation, once.
describe("dayClosedNotice", () => {
  const now = new Date("2026-12-07T05:00:00.000Z"); // 7 December

  it("explains the most recent ticket closed out yesterday or today", () => {
    expect(dayClosedNotice([entry(7, "EXPIRED", "2026-12-06")], now)).toBe(
      "Your token 7 at Andheri West OPD closed before you were served. Join a queue again when one is open.",
    );
  });

  it("says nothing for older closed tickets, other statuses, or no tickets", () => {
    expect(dayClosedNotice([entry(7, "EXPIRED", "2026-12-01")], now)).toBeNull();
    expect(dayClosedNotice([entry(7, "COMPLETED", "2026-12-06")], now)).toBeNull();
    expect(dayClosedNotice([], now)).toBeNull();
  });

  it("stays quiet once the visitor has joined again", () => {
    expect(dayClosedNotice([entry(3, "WAITING", "2026-12-07"), entry(7, "EXPIRED", "2026-12-06")], now)).toBeNull();
  });
});
