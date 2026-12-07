import type { ServiceLocationDto } from "@qm/shared";
import { appendClinics, refreshPageSizes, type ClinicPage } from "./clinicList";

/**
 * The open clinics on screen (QM-86).
 * - `search` is the search these rows answer.
 * - `seq` goes up with every first page and every "Show more" that lands, so each result is
 *   announced once. A quiet refresh leaves it alone.
 * - `addedIds` are the rows the last "Show more" brought in; a first page or a refresh clears it.
 * - `unpaged` is set when the API has no paging (see ClinicPage): the rows are its whole answer.
 */
export type ClinicListState = {
  status: "loading" | "error" | "ready";
  rows: ServiceLocationDto[];
  nextCursor: string | null;
  search: string;
  seq: number;
  addedIds?: string[];
  unpaged?: true;
  error?: string;
  loadingMore: boolean;
  moreError: string | null;
};

export type ClinicPageRequest = {
  search: string;
  cursor: string | null;
  /** Left out for the API's own page size. */
  limit?: number;
  purpose: "first" | "more" | "refresh";
};

/** One request for a page. It never rejects: a failure comes back as a message to show. */
export type FetchClinicPage = (request: ClinicPageRequest) => Promise<{ ok: true; page: ClinicPage } | { ok: false; message: string }>;

export type ClinicListStore = {
  getState(): ClinicListState;
  subscribe(listener: () => void): () => void;
  /** First page for a search. Replaces whatever is shown and drops every request still out. */
  load(search: string): Promise<void>;
  /** Next page under the rows shown. Does nothing unless the list is ready and has a next page. */
  showMore(): Promise<void>;
  /**
   * Re-read the rows on screen in place, so a clinic that closed drops out and one that opened
   * appears, keeping the search and the number of rows. It is quiet (no spinner, no `seq`), and it
   * never takes precedence: it does not start while a first page or "Show more" is out, and its
   * answer is dropped if either has started since, or if the list is no longer the one it read.
   * A refresh held back or dropped that way is remembered, and one refresh, however many were
   * asked for, runs when that first page or "Show more" has finished, whether it worked or not.
   */
  refresh(): Promise<void>;
};

const INITIAL: ClinicListState = {
  status: "loading",
  rows: [],
  nextCursor: null,
  search: "",
  seq: 0,
  loadingMore: false,
  moreError: null,
};

/**
 * The clinic list's state and its three loads, outside React so that every transition happens at
 * once, in one place: there is no render between "a load has started" and anything that asks
 * whether one is under way. The view only mirrors `getState()`.
 */
export function createClinicListStore(fetchPage: FetchClinicPage): ClinicListStore {
  let state = INITIAL;
  const listeners = new Set<() => void>();
  /** Goes up when a first page is asked for: answers to anything older are dropped. */
  let generation = 0;
  /** Goes up when the rows are about to change or have changed: an older refresh is dropped. */
  let revision = 0;
  /** Goes up with every refresh that starts, to tell "a newer refresh" from "a newer load". */
  let refreshes = 0;
  /** A refresh was asked for, or was under way, while a first page or "Show more" was out. */
  let refreshWanted = false;

  /** A first page or "Show more" has finished: run the one refresh that was waiting for it. */
  function settled() {
    if (!refreshWanted) return;
    refreshWanted = false;
    void refresh();
  }

  function set(next: ClinicListState) {
    state = next;
    for (const listener of listeners) listener();
  }

  async function load(search: string) {
    generation += 1;
    revision += 1;
    const mine = generation;
    set({ ...INITIAL, search, seq: state.seq });
    const result = await fetchPage({ search, cursor: null, purpose: "first" });
    if (mine !== generation) return;
    revision += 1;
    if (!result.ok) {
      set({ ...state, status: "error", error: result.message });
      // Nothing is listed, so there is nothing to refresh; Try again loads afresh.
      refreshWanted = false;
      return;
    }
    set({
      ...state,
      status: "ready",
      rows: appendClinics([], result.page.locations),
      nextCursor: result.page.nextCursor,
      unpaged: result.page.unpaged,
      seq: state.seq + 1,
    });
    settled();
  }

  async function showMore() {
    if (state.status !== "ready" || !state.nextCursor || state.loadingMore) return;
    revision += 1;
    const mine = generation;
    set({ ...state, loadingMore: true, moreError: null });
    const result = await fetchPage({ search: state.search, cursor: state.nextCursor, purpose: "more" });
    if (mine !== generation) return;
    revision += 1;
    if (!result.ok) {
      set({ ...state, loadingMore: false, moreError: result.message });
      settled();
      return;
    }
    const rows = appendClinics(state.rows, result.page.locations);
    set({
      ...state,
      rows,
      nextCursor: result.page.nextCursor,
      addedIds: rows.slice(state.rows.length).map((clinic) => clinic.id),
      seq: state.seq + 1,
      loadingMore: false,
    });
    settled();
  }

  async function refresh() {
    if (state.status === "loading" || state.loadingMore) {
      refreshWanted = true;
      return;
    }
    if (state.status !== "ready") return;
    revision += 1;
    refreshes += 1;
    const mine = revision;
    const mineAmongRefreshes = refreshes;
    const search = state.search;
    let rows: ServiceLocationDto[] = [];
    let cursor: string | null = null;
    // One request of the API's own page size when nothing is shown, so an empty list can fill
    // when a clinic opens, and when the API has no paging, where a row count would cut its list
    // before the search is applied here. Otherwise exactly the rows on screen.
    const sizes: Array<number | undefined> = state.rows.length === 0 || state.unpaged ? [undefined] : refreshPageSizes(state.rows.length);
    let unpaged: true | undefined;
    for (const [index, limit] of sizes.entries()) {
      const result = await fetchPage({ search, cursor, limit, purpose: "refresh" });
      if (mine !== revision) {
        // Dropped. A newer refresh will do the job; otherwise a first page or "Show more"
        // started meanwhile, and the rows still need the look this refresh was taking.
        if (mineAmongRefreshes !== refreshes) return;
        const now: ClinicListState = state; // as it is after the wait, not as it was before
        if (now.status === "loading" || now.loadingMore) refreshWanted = true;
        else if (now.status === "ready") void refresh();
        return;
      }
      // Failed: keep the rows already shown.
      if (!result.ok) return;
      rows = appendClinics(rows, result.page.locations);
      cursor = result.page.nextCursor;
      unpaged = result.page.unpaged;
      if (!cursor || index === sizes.length - 1) break;
    }
    // The revision check already implies this; it states the rule the list must never break.
    if (state.status !== "ready" || state.loadingMore || state.search !== search) return;
    set({ ...state, rows, nextCursor: cursor, unpaged, addedIds: undefined });
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load,
    showMore,
    refresh,
  };
}
