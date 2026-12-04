import { describe, expect, it } from "vitest";
import { entryMix } from "./entryMix";

// QM-54: the online vs walk-in bar never divides by zero and always sums to 1 when there's data.
describe("entryMix", () => {
  it("returns each share of the total", () => {
    expect(entryMix(1, 3)).toEqual({ online: 0.25, walkIn: 0.75 });
  });

  it("returns zero shares when there is no activity", () => {
    expect(entryMix(0, 0)).toEqual({ online: 0, walkIn: 0 });
  });
});
