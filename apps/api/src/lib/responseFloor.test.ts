import { afterEach, describe, expect, it, vi } from "vitest";
import { holdResponseUntil } from "./responseFloor";

// QM-214: the phone check's answers are held to a floor, so a suppressed row's quick answer looks
// like one Verify had to check (ADR-008 decision 3).
describe("holdResponseUntil", () => {
  afterEach(() => vi.useRealTimers());

  it("waits until the deadline, and not past it", async () => {
    vi.useFakeTimers({ now: 1_000 });
    let done = false;
    const held = holdResponseUntil(2_500).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(1_499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await held;
    expect(done).toBe(true);
  });

  it("returns at once when the deadline has passed", async () => {
    vi.useFakeTimers({ now: 5_000 });
    const timeout = vi.spyOn(globalThis, "setTimeout");
    await holdResponseUntil(4_000);
    expect(timeout).not.toHaveBeenCalled();
  });
});
