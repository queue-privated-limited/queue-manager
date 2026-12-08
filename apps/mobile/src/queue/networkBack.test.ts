import { describe, expect, it, vi } from "vitest";
import { onNetworkBack } from "./networkBack";

describe("onNetworkBack", () => {
  it("calls the listener on the browser's online event until it is removed", () => {
    const listeners = new Set<() => void>();
    const target = {
      addEventListener: (_type: "online", l: () => void) => void listeners.add(l),
      removeEventListener: (_type: "online", l: () => void) => void listeners.delete(l),
    };
    const listener = vi.fn();
    const remove = onNetworkBack(listener, target);
    for (const l of listeners) l();
    expect(listener).toHaveBeenCalledTimes(1);

    remove();
    expect(listeners.size).toBe(0);
  });

  it("does nothing where there is no such event (React Native)", () => {
    const remove = onNetworkBack(vi.fn(), {});
    expect(() => remove()).not.toThrow();
  });
});
