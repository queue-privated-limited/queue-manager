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

/** How many open streams are listening to this location's queue updates. For tests: nothing else reads it. */
export function queueUpdateListenerCount(locationId: string): number {
  return listenersByLocation.get(locationId)?.size ?? 0;
}

type AccessRevokedListener = (userId: string) => void;

const accessListenersByLocation = new Map<string, Set<AccessRevokedListener>>();

/**
 * Tells this location's open staff streams that `userId` no longer has access (QM-67), so a
 * removed operator's stream ends at once instead of at its next periodic check.
 */
export function publishStaffAccessRevoked(locationId: string, userId: string): void {
  for (const listener of accessListenersByLocation.get(locationId) ?? []) {
    try {
      listener(userId);
    } catch {
      // Isolate failing listener from other subscribers
    }
  }
}

export function subscribeStaffAccessRevoked(
  locationId: string,
  listener: AccessRevokedListener,
): () => void {
  let set = accessListenersByLocation.get(locationId);
  if (!set) {
    set = new Set();
    accessListenersByLocation.set(locationId, set);
  }
  set.add(listener);

  return () => {
    const current = accessListenersByLocation.get(locationId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) accessListenersByLocation.delete(locationId);
  };
}
