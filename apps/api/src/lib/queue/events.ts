import type { QueueUpdateEvent } from "@qm/shared";

type QueueListener = (event: QueueUpdateEvent) => void;

const listenersByLocation = new Map<string, Set<QueueListener>>();

export function publishQueueUpdate(
  locationId: string,
  reason: QueueUpdateEvent["reason"],
): void {
  const listeners = listenersByLocation.get(locationId);
  if (!listeners || listeners.size === 0) return;

  const event: QueueUpdateEvent = {
    type: "queue.updated",
    locationId,
    reason,
    timestamp: new Date().toISOString(),
  };

  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Isolate failing listener from other subscribers
    }
  }
}

export function subscribeQueueUpdates(
  locationId: string,
  listener: QueueListener,
): () => void {
  let set = listenersByLocation.get(locationId);
  if (!set) {
    set = new Set();
    listenersByLocation.set(locationId, set);
  }
  set.add(listener);

  return () => {
    const current = listenersByLocation.get(locationId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listenersByLocation.delete(locationId);
    }
  };
}
