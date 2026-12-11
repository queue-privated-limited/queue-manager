import { describe, expect, it } from "vitest";
import { minTextSize } from "../ui/theme";
import { boardNameProps, boardNameStyle } from "./boardName";

// QM-140: at 200% text size the board cut "Meera (demo walk-in)" to "Meera (dem...", so two
// people whose names start the same couldn't be told apart. The name wraps and shows in full,
// as it does in the Live queue rows.
describe("board name", () => {
  it("is never cut short", () => {
    expect(boardNameProps.numberOfLines).toBeUndefined();
  });

  it("keeps wrapped lines apart and the 14px minimum (QM-77)", () => {
    expect(boardNameStyle.fontSize).toBeGreaterThanOrEqual(minTextSize);
    expect(boardNameStyle.lineHeight).toBeGreaterThan(boardNameStyle.fontSize);
  });
});
