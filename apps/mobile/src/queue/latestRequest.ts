/**
 * "Latest request wins" guard for overlapping async loads (QM-32). Each load calls start()
 * and checks isCurrent() after every await. A response for an older request (an earlier
 * poll, or the previous location after a switch) is dropped instead of overwriting newer state.
 */
export function createLatestRequestGuard() {
  let latest = 0;
  return {
    start(): number {
      latest += 1;
      return latest;
    },
    isCurrent(token: number): boolean {
      return token === latest;
    },
    /** Drops every in-flight request, e.g. when the selected location changes. */
    invalidate(): void {
      latest += 1;
    },
  };
}
