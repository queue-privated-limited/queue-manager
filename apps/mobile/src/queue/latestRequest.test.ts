import { describe, expect, it } from "vitest";
import { createLatestRequestGuard } from "./latestRequest";

// QM-32 review: only the most recently started live-queue request may update state.
describe("createLatestRequestGuard", () => {
  it("treats only the newest request as current", () => {
    const guard = createLatestRequestGuard();
    const a = guard.start();
    const b = guard.start();
    expect(guard.isCurrent(a)).toBe(false); // an older response arriving late is ignored
    expect(guard.isCurrent(b)).toBe(true);
  });

  it("invalidates in-flight requests on reset (e.g. switching location)", () => {
    const guard = createLatestRequestGuard();
    const a = guard.start();
    guard.invalidate();
    expect(guard.isCurrent(a)).toBe(false);
  });
});
