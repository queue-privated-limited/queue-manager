import { describe, expect, it } from "vitest";
import type { ServiceLocationDto } from "@qm/shared";
import { readClinicPage, type ClinicPage } from "./clinicList";
import { createClinicListStore, type ClinicPageRequest } from "./clinicListStore";

function clinic(id: string): ServiceLocationDto {
  return {
    id,
    organizationId: "org_1",
    name: `Clinic ${id}`,
    address: null,
    timezone: "Asia/Kolkata",
    isQueueOpen: true,
    closedForToday: false,
    notifyThreshold: 2,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

const page = (ids: string[], nextCursor: string | null = null): ClinicPage => ({ locations: ids.map(clinic), nextCursor });

type Answer = { ok: true; page: ClinicPage } | { ok: false; message: string };

/** A fetch whose answers the test hands out by hand, in any order, to play out interleavings. */
function harness() {
  const calls: Array<ClinicPageRequest & { answer: (value: Answer) => void }> = [];
  const store = createClinicListStore(
    (request) =>
      new Promise<Answer>((resolve) => {
        calls.push({ ...request, answer: resolve });
      }),
  );
  let changes = 0;
  store.subscribe(() => {
    changes += 1;
  });
  /** Answers the nth request made (0-based) and lets the store act on it. */
  async function answer(index: number, value: ClinicPage | string) {
    calls[index]!.answer(typeof value === "string" ? { ok: false, message: value } : { ok: true, page: value });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  const ids = () => store.getState().rows.map((row) => row.id);
  return { store, calls, answer, ids, changes: () => changes };
}

/** A store showing the first page a, b with more to come. */
async function ready() {
  const h = harness();
  void h.store.load("");
  await h.answer(0, page(["a", "b"], "cursor-1"));
  return h;
}

// QM-86: the visitor's clinic list. The loads are played against one another on purpose.
describe("clinic list store", () => {
  it("starts loading, then shows the first page", async () => {
    const h = harness();
    expect(h.store.getState()).toMatchObject({ status: "loading", rows: [], seq: 0 });
    void h.store.load("dental");
    expect(h.store.getState()).toMatchObject({ status: "loading", search: "dental" });
    expect(h.calls[0]).toMatchObject({ search: "dental", cursor: null, purpose: "first" });
    expect(h.calls[0]!.limit).toBeUndefined();
    await h.answer(0, page(["a", "b"], "cursor-1"));
    expect(h.store.getState()).toMatchObject({ status: "ready", search: "dental", nextCursor: "cursor-1", seq: 1 });
    expect(h.ids()).toEqual(["a", "b"]);
  });

  it("shows an error with nothing listed, and loads again on retry", async () => {
    const h = harness();
    void h.store.load("");
    await h.answer(0, "No connection.");
    expect(h.store.getState()).toMatchObject({ status: "error", error: "No connection.", rows: [], seq: 0 });
    void h.store.load("");
    await h.answer(1, page(["a"]));
    expect(h.store.getState()).toMatchObject({ status: "ready", seq: 1 });
    expect(h.store.getState().error).toBeUndefined();
  });

  it("drops the answer to an older search, whichever comes back first", async () => {
    const h = harness();
    void h.store.load("a");
    void h.store.load("ab");
    await h.answer(1, page(["ab"]));
    await h.answer(0, page(["a"]));
    expect(h.store.getState()).toMatchObject({ status: "ready", search: "ab", seq: 1 });
    expect(h.ids()).toEqual(["ab"]);
  });

  it("does not let an older search's failure replace a newer search's rows", async () => {
    const h = harness();
    void h.store.load("a");
    void h.store.load("ab");
    await h.answer(1, page(["ab"]));
    await h.answer(0, "Server error");
    expect(h.store.getState()).toMatchObject({ status: "ready", search: "ab" });
  });

  it("adds the next page under the rows shown and says which rows are new", async () => {
    const h = await ready();
    void h.store.showMore();
    expect(h.store.getState().loadingMore).toBe(true);
    expect(h.calls[1]).toMatchObject({ search: "", cursor: "cursor-1", purpose: "more" });
    await h.answer(1, page(["b", "c", "d"]));
    expect(h.ids()).toEqual(["a", "b", "c", "d"]);
    expect(h.store.getState()).toMatchObject({ loadingMore: false, nextCursor: null, addedIds: ["c", "d"], seq: 2 });
  });

  it("ignores Show more while one is out, when there is no next page, and when not ready", async () => {
    const h = await ready();
    void h.store.showMore();
    void h.store.showMore();
    expect(h.calls).toHaveLength(2);
    await h.answer(1, page(["c"]));
    void h.store.showMore(); // no next page now
    expect(h.calls).toHaveLength(2);
    void h.store.load("x");
    void h.store.showMore(); // loading
    expect(h.calls).toHaveLength(3);
  });

  it("keeps the rows and shows a message when Show more fails, then works on retry", async () => {
    const h = await ready();
    void h.store.showMore();
    await h.answer(1, "Couldn't load more clinics.");
    expect(h.store.getState()).toMatchObject({ status: "ready", loadingMore: false, moreError: "Couldn't load more clinics.", nextCursor: "cursor-1", seq: 1 });
    expect(h.ids()).toEqual(["a", "b"]);
    void h.store.showMore();
    expect(h.store.getState().moreError).toBeNull();
    await h.answer(2, page(["c"]));
    expect(h.ids()).toEqual(["a", "b", "c"]);
  });

  it("a new search while Show more is out wins, and loadingMore is not left on", async () => {
    const h = await ready();
    void h.store.showMore();
    void h.store.load("dental");
    expect(h.store.getState()).toMatchObject({ status: "loading", loadingMore: false });
    await h.answer(1, page(["c"])); // the Show more answer, now stale
    expect(h.store.getState()).toMatchObject({ status: "loading", rows: [] });
    await h.answer(2, page(["d"]));
    expect(h.store.getState()).toMatchObject({ status: "ready", search: "dental", loadingMore: false });
    expect(h.ids()).toEqual(["d"]);
  });

  describe("quiet refresh", () => {
    it("re-reads the rows on screen in place, without a spinner or a new seq", async () => {
      const h = await ready();
      const before = h.changes();
      void h.store.refresh();
      expect(h.store.getState()).toMatchObject({ status: "ready", loadingMore: false });
      expect(h.changes()).toBe(before); // nothing shown changes while it is out
      expect(h.calls[1]).toMatchObject({ search: "", cursor: null, limit: 2, purpose: "refresh" });
      await h.answer(1, page(["b", "c"], "cursor-2")); // a closed, c took its place
      expect(h.ids()).toEqual(["b", "c"]);
      expect(h.store.getState()).toMatchObject({ status: "ready", nextCursor: "cursor-2", seq: 1, addedIds: undefined });
    });

    it("asks for an ordinary first page when nothing is shown, so an empty list can fill", async () => {
      const h = harness();
      void h.store.load("");
      await h.answer(0, page([]));
      void h.store.refresh();
      expect(h.calls[1]).toMatchObject({ cursor: null, purpose: "refresh" });
      expect(h.calls[1]!.limit).toBeUndefined();
      await h.answer(1, page(["a", "b"], "cursor-1"));
      expect(h.ids()).toEqual(["a", "b"]);
      expect(h.store.getState().nextCursor).toBe("cursor-1");
    });

    it("against an API with no search or paging, keeps the matches through a refresh", async () => {
      // That API ignores q, honours limit, and lists newest first: 20 clinics, 3 of them dental.
      const all = Array.from({ length: 20 }, (_, i) => ({ ...clinic(`c${i}`), name: [5, 12, 18].includes(i) ? `Dental ${i}` : `Clinic ${i}` }));
      const requests: Array<{ limit?: number }> = [];
      const store = createClinicListStore(async ({ search, limit }) => {
        requests.push({ limit });
        return { ok: true, page: readClinicPage({ locations: all.slice(0, limit ?? 20) }, search) };
      });
      await store.load("dental");
      expect(store.getState().rows.map((r) => r.id)).toEqual(["c5", "c12", "c18"]);
      expect(store.getState().unpaged).toBe(true);
      await store.refresh();
      // Asking for "the first 3 rows" would have returned c0..c2 and emptied the list.
      expect(requests[1]!.limit).toBeUndefined();
      expect(store.getState().rows.map((r) => r.id)).toEqual(["c5", "c12", "c18"]);
      await store.refresh();
      expect(store.getState()).toMatchObject({ status: "ready", nextCursor: null, unpaged: true });
      expect(store.getState().rows).toHaveLength(3);
    });

    it("re-reads more rows than one request allows in several requests", async () => {
      const h = harness();
      void h.store.load("");
      const many = Array.from({ length: 150 }, (_, i) => `c${i}`);
      await h.answer(0, page(many, "cursor-1"));
      void h.store.refresh();
      expect(h.calls[1]).toMatchObject({ cursor: null, limit: 100 });
      await h.answer(1, page(many.slice(0, 100), "cursor-100"));
      expect(h.calls[2]).toMatchObject({ cursor: "cursor-100", limit: 50 });
      await h.answer(2, page(many.slice(100), "cursor-150"));
      expect(h.ids()).toEqual(many);
      expect(h.store.getState().nextCursor).toBe("cursor-150");
    });

    it("keeps the rows as they were when it fails", async () => {
      const h = await ready();
      void h.store.refresh();
      await h.answer(1, "Server error");
      expect(h.ids()).toEqual(["a", "b"]);
      expect(h.store.getState()).toMatchObject({ status: "ready", nextCursor: "cursor-1", moreError: null });
      expect(h.store.getState().error).toBeUndefined();
    });

    it("does not start while a search is loading", async () => {
      const h = harness();
      void h.store.load("dental");
      void h.store.refresh();
      expect(h.calls).toHaveLength(1);
      await h.answer(0, page(["a"]));
      expect(h.store.getState()).toMatchObject({ status: "ready", search: "dental" });
    });

    it("does not start while Show more is out, the moment it has been pressed", async () => {
      const h = await ready();
      void h.store.showMore();
      void h.store.refresh(); // same tick: no render has happened in between
      expect(h.calls).toHaveLength(2);
      await h.answer(1, page(["c"]));
      expect(h.ids()).toEqual(["a", "b", "c"]);
      expect(h.store.getState().loadingMore).toBe(false);
    });

    it("does not start after a failed first page", async () => {
      const h = harness();
      void h.store.load("");
      await h.answer(0, "Server error");
      void h.store.refresh();
      expect(h.calls).toHaveLength(1);
    });

    it("a search started while a refresh is out is not disturbed, and the refresh is dropped", async () => {
      const h = await ready();
      void h.store.refresh();
      void h.store.load("dental");
      await h.answer(1, page(["a", "b"])); // the refresh, for the old search
      expect(h.store.getState()).toMatchObject({ status: "loading", search: "dental", rows: [] });
      await h.answer(2, page(["d"]));
      expect(h.store.getState()).toMatchObject({ status: "ready", search: "dental" });
      expect(h.ids()).toEqual(["d"]);
    });

    it("a search that starts and lands while a refresh is out keeps its rows", async () => {
      const h = await ready();
      void h.store.refresh();
      void h.store.load("dental");
      await h.answer(2, page(["d"]));
      await h.answer(1, page(["a", "b"])); // the refresh comes back last
      expect(h.store.getState()).toMatchObject({ status: "ready", search: "dental" });
      expect(h.ids()).toEqual(["d"]);
    });

    it("the same search run again while a refresh is out also drops the refresh", async () => {
      const h = await ready();
      void h.store.refresh();
      void h.store.load(""); // e.g. Try again, or the search cleared and retyped
      await h.answer(1, page(["stale"]));
      expect(h.store.getState().status).toBe("loading");
      await h.answer(2, page(["a", "b", "c"]));
      expect(h.ids()).toEqual(["a", "b", "c"]);
    });

    it("Show more pressed while a refresh is out wins: the page is added and nothing is stuck", async () => {
      const h = await ready();
      void h.store.refresh();
      void h.store.showMore();
      expect(h.store.getState().loadingMore).toBe(true);
      await h.answer(1, page(["a", "b"], "cursor-1")); // the refresh, read before the new page
      expect(h.store.getState().loadingMore).toBe(true);
      await h.answer(2, page(["c", "d"]));
      expect(h.ids()).toEqual(["a", "b", "c", "d"]);
      expect(h.store.getState()).toMatchObject({ loadingMore: false, nextCursor: null, seq: 2 });
    });

    it("a refresh that comes back after Show more has landed does not shrink the list", async () => {
      const h = await ready();
      void h.store.refresh();
      void h.store.showMore();
      await h.answer(2, page(["c", "d"], "cursor-2"));
      await h.answer(1, page(["a", "b"], "cursor-1")); // would cut the list back to two rows
      expect(h.ids()).toEqual(["a", "b", "c", "d"]);
      expect(h.store.getState()).toMatchObject({ nextCursor: "cursor-2", addedIds: ["c", "d"] });
    });

    it("of two refreshes, only the newer one is applied", async () => {
      const h = await ready();
      void h.store.refresh();
      void h.store.refresh();
      await h.answer(2, page(["b"]));
      await h.answer(1, page(["a", "b"], "cursor-1")); // older picture, arrives last
      expect(h.ids()).toEqual(["b"]);
    });

    it("a multi-request refresh stops as soon as a search starts", async () => {
      const h = harness();
      void h.store.load("");
      await h.answer(0, page(Array.from({ length: 150 }, (_, i) => `c${i}`), "cursor-1"));
      void h.store.refresh();
      void h.store.load("dental");
      await h.answer(1, page(["c0"], "cursor-100"));
      expect(h.calls).toHaveLength(3); // first page, refresh part one, the search: no part two
      expect(h.calls[2]).toMatchObject({ purpose: "first", search: "dental" });
    });

    it("after a refresh, Show more continues from the refreshed cursor", async () => {
      const h = await ready();
      void h.store.refresh();
      await h.answer(1, page(["b", "c"], "cursor-2"));
      void h.store.showMore();
      expect(h.calls[2]).toMatchObject({ cursor: "cursor-2", purpose: "more" });
    });
  });

  describe("a refresh asked for while something else is out", () => {
    const refreshCalls = (h: Awaited<ReturnType<typeof ready>>) => h.calls.filter((call) => call.purpose === "refresh");

    it("skipped during Show more, runs once after the page lands", async () => {
      const h = await ready();
      void h.store.showMore();
      void h.store.refresh();
      expect(refreshCalls(h)).toHaveLength(0);
      await h.answer(1, page(["c", "d"], "cursor-2"));
      expect(h.ids()).toEqual(["a", "b", "c", "d"]);
      // It re-reads all four rows now on screen.
      expect(refreshCalls(h)).toHaveLength(1);
      expect(h.calls[2]).toMatchObject({ purpose: "refresh", cursor: null, limit: 4 });
      await h.answer(2, page(["a", "c", "d", "e"], "cursor-3")); // b closed meanwhile
      expect(h.ids()).toEqual(["a", "c", "d", "e"]);
      expect(h.store.getState()).toMatchObject({ status: "ready", loadingMore: false, nextCursor: "cursor-3" });
      expect(refreshCalls(h)).toHaveLength(1);
    });

    it("skipped during Show more, still runs when Show more fails", async () => {
      const h = await ready();
      void h.store.showMore();
      void h.store.refresh();
      await h.answer(1, "Couldn't load more clinics.");
      expect(h.store.getState()).toMatchObject({ loadingMore: false, moreError: "Couldn't load more clinics." });
      expect(refreshCalls(h)).toHaveLength(1);
      expect(h.calls[2]).toMatchObject({ purpose: "refresh", limit: 2 });
      await h.answer(2, page(["b"]));
      expect(h.ids()).toEqual(["b"]);
      // The refresh is quiet: the Show more message stays until the visitor tries again.
      expect(h.store.getState().moreError).toBe("Couldn't load more clinics.");
    });

    it("skipped during a search, runs once after the search lands", async () => {
      const h = harness();
      void h.store.load("dental");
      void h.store.refresh();
      expect(h.calls).toHaveLength(1);
      await h.answer(0, page(["a", "b"], "cursor-1"));
      expect(h.calls).toHaveLength(2);
      expect(h.calls[1]).toMatchObject({ purpose: "refresh", search: "dental", limit: 2 });
      await h.answer(1, page(["a", "b"], "cursor-1"));
      expect(h.calls).toHaveLength(2);
      expect(h.store.getState()).toMatchObject({ status: "ready", search: "dental", seq: 1 });
    });

    it("skipped during a search that fails, does not run: nothing is listed to refresh", async () => {
      const h = harness();
      void h.store.load("dental");
      void h.store.refresh();
      await h.answer(0, "Server error");
      expect(h.calls).toHaveLength(1);
      expect(h.store.getState().status).toBe("error");
      // And it is not left over for the retry to run twice.
      void h.store.load("dental");
      await h.answer(1, page(["a"]));
      expect(h.calls).toHaveLength(2);
    });

    it("several skipped collapse to one", async () => {
      const h = await ready();
      void h.store.showMore();
      void h.store.refresh();
      void h.store.refresh();
      void h.store.refresh();
      await h.answer(1, page(["c"]));
      expect(refreshCalls(h)).toHaveLength(1);
      await h.answer(2, page(["a", "b", "c"]));
      expect(refreshCalls(h)).toHaveLength(1);
      expect(h.calls).toHaveLength(3);
    });

    it("skipped across a search that is itself replaced, runs once after the newest search", async () => {
      const h = harness();
      void h.store.load("a");
      void h.store.refresh();
      void h.store.load("ab");
      void h.store.refresh();
      await h.answer(0, page(["a"])); // stale search: settles nothing
      expect(h.calls).toHaveLength(2);
      await h.answer(1, page(["ab"]));
      expect(h.calls).toHaveLength(3);
      expect(h.calls[2]).toMatchObject({ purpose: "refresh", search: "ab" });
    });

    it("none wanted, none run: after a search and after Show more", async () => {
      const h = await ready();
      expect(h.calls).toHaveLength(1);
      void h.store.showMore();
      await h.answer(1, page(["c"], "cursor-2"));
      expect(h.calls).toHaveLength(2);
      void h.store.showMore();
      await h.answer(2, "Server error");
      expect(h.calls).toHaveLength(3);
      void h.store.load("x");
      await h.answer(3, page(["x"]));
      expect(h.calls).toHaveLength(4);
      expect(refreshCalls(h)).toHaveLength(0);
    });

    it("a refresh under way when Show more starts is run again once the page lands", async () => {
      const h = await ready();
      void h.store.refresh(); // call 1
      void h.store.showMore(); // call 2
      await h.answer(1, page(["b"], "cursor-1")); // dropped: Show more is out
      expect(h.ids()).toEqual(["a", "b"]);
      expect(refreshCalls(h)).toHaveLength(1);
      await h.answer(2, page(["c", "d"]));
      expect(refreshCalls(h)).toHaveLength(2);
      expect(h.calls[3]).toMatchObject({ purpose: "refresh", limit: 4 });
      await h.answer(3, page(["b", "c", "d"]));
      expect(h.ids()).toEqual(["b", "c", "d"]);
    });

    it("a refresh that comes back after Show more has already landed is taken again at once", async () => {
      const h = await ready();
      void h.store.refresh(); // call 1
      void h.store.showMore(); // call 2
      await h.answer(2, page(["c", "d"]));
      expect(refreshCalls(h)).toHaveLength(1);
      await h.answer(1, page(["b"], "cursor-1")); // dropped, and nothing is out now
      expect(h.ids()).toEqual(["a", "b", "c", "d"]);
      expect(refreshCalls(h)).toHaveLength(2);
      await h.answer(3, page(["b", "c", "d"]));
      expect(h.ids()).toEqual(["b", "c", "d"]);
      expect(h.calls).toHaveLength(4);
    });

    it("an older refresh dropped for a newer refresh does not start a third", async () => {
      const h = await ready();
      void h.store.refresh();
      void h.store.refresh();
      await h.answer(1, page(["a", "b"], "cursor-1"));
      await h.answer(2, page(["b"]));
      expect(h.calls).toHaveLength(3);
      expect(h.ids()).toEqual(["b"]);
    });
  });

  it("stops telling a listener that has unsubscribed", async () => {
    const h = harness();
    let count = 0;
    const stop = h.store.subscribe(() => {
      count += 1;
    });
    void h.store.load("");
    expect(count).toBe(1);
    stop();
    await h.answer(0, page(["a"]));
    expect(count).toBe(1);
  });
});
