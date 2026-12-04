export type LiveQueueState = "loading" | "error" | "empty" | "list";

/**
 * Which state the live queue should render (QM-32). The empty state ("No active tokens")
 * appears only after a load has succeeded. Before that it's loading, or an error with retry.
 * After a later refresh fails, the last loaded list stays visible alongside the error banner.
 */
export function liveQueueState({
  loaded,
  error,
  count,
}: {
  loaded: boolean;
  error: string | null;
  count: number;
}): LiveQueueState {
  if (!loaded) return error ? "error" : "loading";
  return count > 0 ? "list" : "empty";
}
