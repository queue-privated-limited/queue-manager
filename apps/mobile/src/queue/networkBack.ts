/**
 * Tells the app the network is back. Browsers fire `online` on the window. React Native has no
 * such event without a native network module, which the app does not ship; there the live sync's
 * own retries, a few seconds apart, are what notice (see `reconnectDelayMs`).
 */
type OnlineTarget = {
  addEventListener?: (type: "online", listener: () => void) => void;
  removeEventListener?: (type: "online", listener: () => void) => void;
};

/** Calls `listener` each time the network comes back. Returns the function that stops it. */
export function onNetworkBack(listener: () => void, target: OnlineTarget = globalThis as OnlineTarget): () => void {
  if (typeof target.addEventListener !== "function") return () => undefined;
  target.addEventListener("online", listener);
  return () => target.removeEventListener?.("online", listener);
}
