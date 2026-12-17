import { describe, expect, it } from "vitest";
import {
  ACTIVE_QUEUE_STATUSES,
  ALLOWED_DESK_TRANSITIONS,
  BRING_BACK_WINDOW_MS,
  bringBackPlacement,
  DESK_TARGET_STATUSES,
  deskUndoTarget,
  isActiveStatus,
  isDeskCall,
  isDeskReversal,
  isWaitingStatus,
  PLACEMENTS,
  QueueStatusSchema,
  QueueStatusUpdateRequestSchema,
  UNDO_COMPLETE_WINDOW_MS,
  WAITING_QUEUE_STATUSES,
  type DeskTargetStatus,
  type QueueStatus,
} from "./index";

const ALL_STATUSES = QueueStatusSchema.options;

describe("status groups", () => {
  it("a ticket is active while waiting, notified or being served", () => {
    expect(ACTIVE_QUEUE_STATUSES).toEqual(["WAITING", "NOTIFIED", "IN_PROGRESS"]);
    expect(ALL_STATUSES.filter(isActiveStatus)).toEqual(["WAITING", "NOTIFIED", "IN_PROGRESS"]);
  });

  it("a ticket is waiting while not yet called: WAITING or NOTIFIED", () => {
    expect(WAITING_QUEUE_STATUSES).toEqual(["WAITING", "NOTIFIED"]);
    expect(ALL_STATUSES.filter(isWaitingStatus)).toEqual(["WAITING", "NOTIFIED"]);
  });

  it("every waiting status is active", () => {
    for (const status of WAITING_QUEUE_STATUSES) expect(isActiveStatus(status)).toBe(true);
  });

  it("a status the app doesn't know is neither", () => {
    expect(isActiveStatus("")).toBe(false);
    expect(isWaitingStatus("SOMETHING_NEW")).toBe(false);
  });
});

describe("ALLOWED_DESK_TRANSITIONS", () => {
  it("names a move for every status, and only to statuses the desk may set", () => {
    expect(Object.keys(ALLOWED_DESK_TRANSITIONS).sort()).toEqual([...ALL_STATUSES].sort());
    for (const targets of Object.values(ALLOWED_DESK_TRANSITIONS)) {
      for (const to of targets) expect(DESK_TARGET_STATUSES).toContain(to);
    }
  });

  it("allows the desk's moves (QM-64)", () => {
    expect(ALLOWED_DESK_TRANSITIONS).toEqual({
      WAITING: ["IN_PROGRESS", "NO_SHOW", "CANCELLED"],
      NOTIFIED: ["IN_PROGRESS", "NO_SHOW", "CANCELLED"],
      IN_PROGRESS: ["COMPLETED", "NO_SHOW", "WAITING", "CANCELLED"],
      COMPLETED: ["IN_PROGRESS"],
      NO_SHOW: ["WAITING", "IN_PROGRESS"],
      CANCELLED: [],
      EXPIRED: [],
    });
  });

  it("is what the status request accepts", () => {
    for (const status of DESK_TARGET_STATUSES) {
      expect(QueueStatusUpdateRequestSchema.safeParse({ status }).success).toBe(true);
    }
    expect(QueueStatusUpdateRequestSchema.safeParse({ status: "NOTIFIED" }).success).toBe(false);
    expect(QueueStatusUpdateRequestSchema.safeParse({ status: "EXPIRED" }).success).toBe(false);
    for (const placement of PLACEMENTS) {
      expect(QueueStatusUpdateRequestSchema.safeParse({ status: "WAITING", placement }).success).toBe(true);
    }
    expect(QueueStatusUpdateRequestSchema.safeParse({ status: "WAITING", placement: "front" }).success).toBe(false);
  });
});

describe("isDeskReversal", () => {
  it("undoing Start, a no-show or Complete is a reversal", () => {
    expect(isDeskReversal("IN_PROGRESS", "WAITING")).toBe(true);
    expect(isDeskReversal("NO_SHOW", "WAITING")).toBe(true);
    expect(isDeskReversal("NO_SHOW", "IN_PROGRESS")).toBe(true);
    expect(isDeskReversal("COMPLETED", "IN_PROGRESS")).toBe(true);
  });

  it("a forward move is not", () => {
    expect(isDeskReversal("WAITING", "IN_PROGRESS")).toBe(false);
    expect(isDeskReversal("NOTIFIED", "IN_PROGRESS")).toBe(false);
    expect(isDeskReversal("IN_PROGRESS", "COMPLETED")).toBe(false);
    expect(isDeskReversal("WAITING", "NO_SHOW")).toBe(false);
    expect(isDeskReversal("IN_PROGRESS", "CANCELLED")).toBe(false);
  });

  it("every reversal is an allowed move", () => {
    for (const from of ALL_STATUSES) {
      for (const to of DESK_TARGET_STATUSES) {
        if (isDeskReversal(from, to)) expect(ALLOWED_DESK_TRANSITIONS[from]).toContain(to);
      }
    }
  });
});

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

describe("deskUndoTarget (QM-64)", () => {
  it("Undo after Start puts the ticket back in line", () => {
    expect(deskUndoTarget("WAITING", "IN_PROGRESS")).toBe("WAITING");
    expect(deskUndoTarget("NOTIFIED", "IN_PROGRESS")).toBe("WAITING");
  });

  it("Undo after Complete reopens the visit", () => {
    expect(deskUndoTarget("IN_PROGRESS", "COMPLETED")).toBe("IN_PROGRESS");
  });

  it("Undo after a no-show puts them back where they were", () => {
    expect(deskUndoTarget("WAITING", "NO_SHOW")).toBe("WAITING");
    expect(deskUndoTarget("NOTIFIED", "NO_SHOW")).toBe("WAITING");
    expect(deskUndoTarget("IN_PROGRESS", "NO_SHOW")).toBe("IN_PROGRESS");
  });

  it("offers no Undo for a removal, an undo, or a reopen", () => {
    expect(deskUndoTarget("WAITING", "CANCELLED")).toBeNull();
    expect(deskUndoTarget("IN_PROGRESS", "WAITING")).toBeNull();
    expect(deskUndoTarget("COMPLETED", "IN_PROGRESS")).toBeNull();
    expect(deskUndoTarget("NO_SHOW", "WAITING")).toBeNull();
  });

  it("every Undo is a reversal the API allows from where the move landed", () => {
    for (const from of ALL_STATUSES) {
      for (const to of ALLOWED_DESK_TRANSITIONS[from]) {
        const target = deskUndoTarget(from, to);
        if (target === null) continue;
        expect(ALLOWED_DESK_TRANSITIONS[to as QueueStatus]).toContain(target);
        expect(isDeskReversal(to, target as DeskTargetStatus)).toBe(true);
      }
    }
  });
});

describe("windows", () => {
  it("a completed visit can be reopened for 10 minutes, a no-show keeps their place for 30", () => {
    expect(UNDO_COMPLETE_WINDOW_MS).toBe(10 * 60_000);
    expect(BRING_BACK_WINDOW_MS).toBe(30 * 60_000);
  });
});

describe("bringBackPlacement", () => {
  const now = new Date("2026-12-07T06:00:00.000Z");

  it("keeps the original place within the window, the end of the line after it", () => {
    expect(bringBackPlacement("2026-12-07T05:31:00.000Z", now)).toBe("original");
    expect(bringBackPlacement("2026-12-07T05:30:00.000Z", now)).toBe("original");
    expect(bringBackPlacement("2026-12-07T05:29:00.000Z", now)).toBe("end");
  });

  it("takes a Date as well as an ISO string", () => {
    expect(bringBackPlacement(new Date("2026-12-07T05:45:00.000Z"), now)).toBe("original");
    expect(bringBackPlacement(new Date("2026-12-07T04:00:00.000Z"), now)).toBe("end");
  });

  it("uses the current time by default", () => {
    expect(bringBackPlacement(new Date())).toBe("original");
  });
});
