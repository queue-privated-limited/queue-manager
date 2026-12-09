import { refreshPageSizes } from "./clinicList";

/**
 * Shortest time between two re-reads of the public clinic list started by live queue updates
 * (QM-102). The list allows 600 requests a minute per network address (QM-86) and a waiting
 * room shares one: at one request per 15 s a phone sends at most 4 a minute, so 100 phones in a
 * moving queue send at most 400, leaving room for first loads and searches. A re-read of several
 * pages (after "Show more") waits that long per request it sent.
 */
export const CLINIC_LIST_REFRESH_GAP_MS = 15_000;

export type ClinicListRefresher = {
  /**
   * A queue update that may have changed the list. Re-reads at once if the last re-read started
   * at least a gap ago; otherwise one re-read, however many updates arrive meanwhile, runs when
   * the gap has passed, so the last update is still reflected.
   */
  afterQueueUpdate(): Promise<void>;
  /** The visitor's own join or leave: re-read at once. It covers any re-read still waiting. */
  now(): Promise<void>;
  /**
   * The screen has gone: drop any re-read still waiting. Not final, so a remount under React's
   * StrictMode keeps working.
   */
  stop(): void;
};

/**
 * How many requests a re-read of the list on screen sends: one per page of rows shown, and one
 * when nothing is shown or the API has no paging (see clinicListStore's refresh).
 */
export function clinicListRereadRequests(list: { rows: ReadonlyArray<unknown>; unpaged?: true }): number {
  return list.rows.length === 0 || list.unpaged ? 1 : refreshPageSizes(list.rows.length).length;
}

/**
 * Spaces out the clinic-list re-reads that live queue updates ask for (QM-102). `requests` says
 * how many requests a re-read starting now will send; the next one waits a gap for each.
 */
export function createClinicListRefresher(
  reread: () => Promise<void>,
  requests: () => number = () => 1,
  gapMs = CLINIC_LIST_REFRESH_GAP_MS,
): ClinicListRefresher {
  let lastStartedAt: number | null = null;
  let lastGapMs = gapMs;
  let waiting: ReturnType<typeof setTimeout> | null = null;

  function cancelWaiting() {
    if (waiting) clearTimeout(waiting);
    waiting = null;
  }

  function run(): Promise<void> {
    cancelWaiting();
    lastStartedAt = Date.now();
    lastGapMs = gapMs * Math.max(1, requests());
    return reread();
  }

  return {
    afterQueueUpdate() {
      if (waiting) return Promise.resolve();
      const sinceLast = lastStartedAt === null ? Infinity : Date.now() - lastStartedAt;
      if (sinceLast >= lastGapMs) return run();
      waiting = setTimeout(() => void run(), lastGapMs - sinceLast);
      return Promise.resolve();
    },
    now: run,
    stop: cancelWaiting,
  };
}
