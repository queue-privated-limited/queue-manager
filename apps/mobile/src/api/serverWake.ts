/**
 * Whether the app is waiting on a slow server, most often a cold start (QM-70). A tiny store that
 * React reads with useSyncExternalStore. Plain module so it can be unit-tested.
 */
export function createServerWakeStore() {
  let waking = false;
  const listeners = new Set<() => void>();
  return {
    isWaking: () => waking,
    set(next: boolean) {
      if (next === waking) return;
      waking = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type ServerWakeStore = ReturnType<typeof createServerWakeStore>;

/**
 * Wakes the server as the app opens, so it's starting up while the user is still reading the
 * first screen. Nothing depends on the answer: a failure shows up on the screen that needs data.
 */
export async function pingServer(
  apiFetch: (input: string) => Promise<Response>,
  baseUrl: string,
): Promise<boolean> {
  try {
    return (await apiFetch(`${baseUrl}/health`)).ok;
  } catch {
    return false;
  }
}
