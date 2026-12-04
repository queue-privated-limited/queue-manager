import { describe, expect, it } from "vitest";
import { boardEntry } from "./boardEntry";

const e = (tokenNumber: number, status: string) => ({ tokenNumber, status }) as { tokenNumber: number; status: "WAITING" | "NOTIFIED" | "IN_PROGRESS" };

// QM-54 review: the board shows the most recently called patient, else the next in line.
describe("boardEntry", () => {
  it("shows the most recently called (highest token) when several are in progress", () => {
    expect(boardEntry([e(2, "IN_PROGRESS"), e(3, "IN_PROGRESS"), e(4, "WAITING")])).toEqual({
      entry: e(3, "IN_PROGRESS"),
      serving: true,
    });
  });

  it("shows the next in line (lowest waiting or notified token) when nobody is being served", () => {
    expect(boardEntry([e(5, "WAITING"), e(4, "NOTIFIED")])).toEqual({ entry: e(4, "NOTIFIED"), serving: false });
  });

  it("returns no entry for an empty queue", () => {
    expect(boardEntry([])).toEqual({ entry: null, serving: false });
  });
});
