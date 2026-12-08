import { describe, expect, it } from "vitest";
import { revealScrollY } from "./reveal";

describe("revealScrollY (QM-97)", () => {
  const view = { scrollY: 0, viewportHeight: 600 };

  it("leaves the screen alone when the block is already fully visible", () => {
    expect(revealScrollY({ top: 100, height: 200 }, view, 16)).toBeNull();
  });

  it("scrolls down just far enough to show a block that opened below the fold", () => {
    // The leave confirmation: top at 520, 220 tall, so its bottom (740) is 140 below the view.
    expect(revealScrollY({ top: 520, height: 220 }, view, 16)).toBe(740 + 16 - 600);
  });

  it("scrolls up to a block above the visible part", () => {
    expect(revealScrollY({ top: 100, height: 50 }, { scrollY: 400, viewportHeight: 600 }, 16)).toBe(84);
  });

  it("shows a block taller than the view from its top", () => {
    expect(revealScrollY({ top: 300, height: 900 }, view, 16)).toBe(284);
  });

  it("never scrolls above the start", () => {
    expect(revealScrollY({ top: 5, height: 20 }, { scrollY: 100, viewportHeight: 600 }, 16)).toBe(0);
  });
});
