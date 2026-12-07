import { describe, expect, it } from "vitest";
import type { QueueEntryDto } from "@qm/shared";
import { announcement, formatVisitDate, recentVisits, visitOutcome } from "./outcome";

type Visit = Pick<QueueEntryDto, "id" | "tokenNumber" | "status" | "queueDate" | "locationName" | "createdAt" | "updatedAt">;
const v = (
  id: string,
  tokenNumber: number,
  status: QueueEntryDto["status"],
  queueDate: string,
  times: { createdAt?: string; updatedAt?: string } = {},
): Visit => ({
  id,
  tokenNumber,
  status,
  queueDate,
  locationName: "Andheri West OPD",
  createdAt: times.createdAt ?? `${queueDate}T05:00:00.000Z`,
  updatedAt: times.updatedAt ?? times.createdAt ?? `${queueDate}T05:00:00.000Z`,
});
const now = new Date("2026-12-07T06:00:00.000Z"); // 7 December, 11:30 IST

// QM-63: a visitor always learns how their visit ended.
describe("visitOutcome", () => {
  it.each<[QueueEntryDto["status"], string, string]>([
    ["COMPLETED", "Visit complete", "Thanks for visiting Andheri West OPD. Token 7 was served."],
    [
      "NO_SHOW",
      "You were marked as missed",
      "Token 7 at Andheri West OPD was called, but you were marked as missed. If you're still here, speak to the front desk.",
    ],
    [
      "CANCELLED",
      "Ticket cancelled",
      "Token 7 at Andheri West OPD was cancelled. If you didn't leave, speak to the front desk. You can join again whenever you're ready.",
    ],
    [
      "EXPIRED",
      "Your turn wasn't reached",
      "Token 7 at Andheri West OPD closed before you were served. Join a queue again when one is open.",
    ],
  ])("explains a %s visit from today", (status, title, body) => {
    expect(visitOutcome([v("a", 7, status, "2026-12-07")], now)).toMatchObject({ title, body, status });
  });

  it("picks the visit that ended most recently, not the one joined most recently", () => {
    // Joined A at 09:00 and B at 10:00; left B at 10:05; served at A at 11:00.
    const out = visitOutcome(
      [
        v("A", 3, "COMPLETED", "2026-12-07", { createdAt: "2026-12-07T03:30:00.000Z", updatedAt: "2026-12-07T05:30:00.000Z" }),
        v("B", 9, "CANCELLED", "2026-12-07", { createdAt: "2026-12-07T04:30:00.000Z", updatedAt: "2026-12-07T04:35:00.000Z" }),
      ],
      now,
    );
    expect(out?.title).toBe("Visit complete");
  });

  it("includes yesterday's visit and drops the day before", () => {
    expect(visitOutcome([v("a", 7, "COMPLETED", "2026-12-06")], now)?.title).toBe("Visit complete");
    expect(visitOutcome([v("a", 7, "COMPLETED", "2026-12-05")], now)).toBeNull();
  });

  it("says nothing while the visitor is in a queue, or with no visits", () => {
    expect(visitOutcome([v("a", 1, "WAITING", "2026-12-07"), v("b", 7, "COMPLETED", "2026-12-07")], now)).toBeNull();
    expect(visitOutcome([], now)).toBeNull();
  });
});

describe("announcement", () => {
  it("announces being called, once, when a ticket becomes IN_PROGRESS", () => {
    const before = [v("a", 7, "NOTIFIED", "2026-12-07")];
    const after = [v("a", 7, "IN_PROGRESS", "2026-12-07")];
    expect(announcement(before, after, now)).toBe("It's your turn. Token 7. Go to the counter now.");
    expect(announcement(after, after, now)).toBeNull();
  });

  it("announces how a visit ended when an active ticket finishes", () => {
    const before = [v("a", 7, "IN_PROGRESS", "2026-12-07")];
    const after = [v("a", 7, "COMPLETED", "2026-12-07", { updatedAt: "2026-12-07T05:50:00.000Z" })];
    expect(announcement(before, after, now)).toBe("Visit complete. Thanks for visiting Andheri West OPD. Token 7 was served.");
  });

  it("announces being brought back into the queue, with the (possibly new) token", () => {
    const before = [v("a", 7, "NO_SHOW", "2026-12-07")];
    expect(announcement(before, [v("a", 15, "WAITING", "2026-12-07")], now)).toBe("You're back in the queue. Token 15.");
    expect(announcement([], [v("a", 15, "WAITING", "2026-12-07")], now)).toBeNull();
  });

  it("announces being called on first load too, but not old outcomes", () => {
    expect(announcement([], [v("a", 7, "IN_PROGRESS", "2026-12-07")], now)).toBe(
      "It's your turn. Token 7. Go to the counter now.",
    );
    expect(announcement([], [v("a", 7, "COMPLETED", "2026-12-07")], now)).toBeNull();
  });
});

describe("recentVisits", () => {
  it("lists finished visits, most recently ended first, capped", () => {
    const list = recentVisits(
      [
        v("a", 1, "WAITING", "2026-12-07"),
        v("b", 2, "COMPLETED", "2026-12-05", { updatedAt: "2026-12-05T05:00:00.000Z" }),
        v("c", 3, "EXPIRED", "2026-12-06", { updatedAt: "2026-12-06T05:00:00.000Z" }),
      ],
      5,
    );
    expect(list.map((x) => x.id)).toEqual(["c", "b"]);
    expect(recentVisits([v("a", 1, "COMPLETED", "2026-12-01"), v("b", 2, "COMPLETED", "2026-12-02")], 1)).toHaveLength(1);
  });
});

describe("formatVisitDate", () => {
  it("formats a queue date as a short day and month", () => {
    expect(formatVisitDate("2026-12-06")).toBe("6 Dec");
    expect(formatVisitDate("2026-01-31")).toBe("31 Jan");
  });
});
