import { describe, expect, it, vi } from "vitest";
import { publishQueueUpdate, subscribeQueueUpdates } from "./events";

describe("queue events pub/sub", () => {
  it("delivers events to matching locationId subscribers and stops after unsubscribe", () => {
    const listenerA = vi.fn();
    const listenerB = vi.fn();

    const unsubA = subscribeQueueUpdates("loc_1", listenerA);
    const unsubB = subscribeQueueUpdates("loc_2", listenerB);

    publishQueueUpdate("loc_1", "joined");
    expect(listenerA).toHaveBeenCalledTimes(1);
    expect(listenerA).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "queue.updated",
        locationId: "loc_1",
        reason: "joined",
      }),
    );
    expect(listenerB).not.toHaveBeenCalled();

    unsubA();
    unsubB();

    publishQueueUpdate("loc_1", "status");
    expect(listenerA).toHaveBeenCalledTimes(1);
  });

  it("isolates throwing listeners so other subscribers still receive events", () => {
    const throwing = vi.fn(() => {
      throw new Error("boom");
    });
    const healthy = vi.fn();

    const unsub1 = subscribeQueueUpdates("loc_iso", throwing);
    const unsub2 = subscribeQueueUpdates("loc_iso", healthy);

    publishQueueUpdate("loc_iso", "walkin");
    expect(throwing).toHaveBeenCalledTimes(1);
    expect(healthy).toHaveBeenCalledTimes(1);

    unsub1();
    unsub2();
  });
});
