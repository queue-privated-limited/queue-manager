import { describe, expect, it } from "vitest";
import { LOCATION_SEARCH_MAX_LENGTH, LOCATION_SEARCH_MAX_WORDS, LocationListQuerySchema, type ServiceLocationDto } from "@qm/shared";
import {
  appendClinics,
  clinicCountMessage,
  matchesClinicSearch,
  clinicListPath,
  noMatchesMessage,
  normalizeSearch,
  onlyOwnClinicsMessage,
  readClinicPage,
  refreshPageSizes,
} from "./clinicList";

function clinic(id: string, name = `Clinic ${id}`, address: string | null = null): ServiceLocationDto {
  return {
    id,
    organizationId: "org_1",
    name,
    address,
    timezone: "Asia/Kolkata",
    isQueueOpen: true,
    closedForToday: false,
    notifyThreshold: 2,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

// QM-86: the visitor's clinic search and paging.
describe("normalizeSearch", () => {
  it("drops outer spaces and collapses inner ones", () => {
    expect(normalizeSearch("  aarey   road ")).toBe("aarey road");
    expect(normalizeSearch("   ")).toBe("");
  });

  it("never sends more than the API accepts", () => {
    const long = normalizeSearch(`${"a".repeat(LOCATION_SEARCH_MAX_LENGTH - 1)} bcd`);
    expect(long.length).toBeLessThanOrEqual(LOCATION_SEARCH_MAX_LENGTH);
    expect(long).toBe(long.trim());
    expect(LocationListQuerySchema.safeParse({ q: long }).success).toBe(true);
  });
});

describe("normalizeSearch word cap", () => {
  it("keeps the first 8 different words, so the API never refuses what the app sends", () => {
    const typed = "one two three four five six seven eight nine ten";
    const sent = normalizeSearch(typed);
    expect(sent).toBe("one two three four five six seven eight");
    expect(sent.split(" ")).toHaveLength(LOCATION_SEARCH_MAX_WORDS);
    expect(LocationListQuerySchema.safeParse({ q: sent }).success).toBe(true);
    expect(LocationListQuerySchema.safeParse({ q: typed }).success).toBe(false);
  });

  it("counts a repeated word once", () => {
    expect(normalizeSearch("a a b b c d e f g h i")).toBe("a b c d e f g h");
  });
});

describe("matchesClinicSearch", () => {
  const smile = clinic("a", "Smile Dental Care", "Aarey Road, Goregaon East");

  it("needs every word, in the name or the address, in any letter case", () => {
    expect(matchesClinicSearch(smile, "dental")).toBe(true);
    expect(matchesClinicSearch(smile, "AAREY dental")).toBe(true);
    expect(matchesClinicSearch(smile, "aarey eye")).toBe(false);
    expect(matchesClinicSearch(smile, "")).toBe(true);
  });

  it("copes with a clinic that has no address", () => {
    expect(matchesClinicSearch(clinic("b", "Family Clinic"), "family")).toBe(true);
    expect(matchesClinicSearch(clinic("b", "Family Clinic"), "road")).toBe(false);
  });
});

describe("clinicListPath", () => {
  it("asks for open clinics, with no search or cursor on the first plain page", () => {
    expect(clinicListPath({ search: "" })).toBe("/locations?openOnly=true");
  });

  it("encodes the search and the cursor", () => {
    const path = clinicListPath({ search: "dr. shah & sons", cursor: "abc_-123" });
    const params = new URL(`http://x${path}`).searchParams;
    expect(Object.fromEntries(params)).toEqual({ openOnly: "true", q: "dr. shah & sons", cursor: "abc_-123" });
    expect(LocationListQuerySchema.parse(Object.fromEntries(params))).toMatchObject({
      q: ["dr.", "shah", "&", "sons"],
      openOnly: true,
      cursor: "abc_-123",
    });
  });
});

describe("refreshPageSizes", () => {
  it("re-reads the rows on screen in as few requests as the API's limit allows", () => {
    expect(refreshPageSizes(0)).toEqual([]);
    expect(refreshPageSizes(20)).toEqual([20]);
    expect(refreshPageSizes(100)).toEqual([100]);
    expect(refreshPageSizes(250)).toEqual([100, 100, 50]);
  });

  it("asks for a page size the API accepts as given", () => {
    const params = new URL(`http://x${clinicListPath({ search: "", limit: 49 })}`).searchParams;
    expect(LocationListQuerySchema.parse(Object.fromEntries(params)).limit).toBe(49);
  });
});

describe("readClinicPage", () => {
  it("reads a page and its cursor", () => {
    expect(readClinicPage({ locations: [clinic("a")], hasMore: true, nextCursor: "next" }, "")).toEqual({
      locations: [clinic("a")],
      nextCursor: "next",
    });
    expect(readClinicPage({ locations: [clinic("a")], hasMore: false, nextCursor: null }, "").nextCursor).toBeNull();
  });

  it("trusts the rows of an API that searches, and does not filter them again", () => {
    // The API may match in ways this code does not (its own case folding); its answer stands.
    const page = readClinicPage({ locations: [clinic("a", "İstanbul Klinik")], hasMore: false, nextCursor: null }, "istanbul");
    expect(page.locations).toHaveLength(1);
  });

  it("reads an older API's body, or a broken one, as a last page", () => {
    expect(readClinicPage({ locations: [clinic("a")] }, "")).toEqual({ locations: [clinic("a")], nextCursor: null, unpaged: true });
    expect(readClinicPage({ hasMore: true }, "")).toEqual({ locations: [], nextCursor: null });
    expect(readClinicPage(null, "")).toEqual({ locations: [], nextCursor: null, unpaged: true });
    expect(readClinicPage("not json we know", "")).toEqual({ locations: [], nextCursor: null, unpaged: true });
  });

  it("leaves out anything in the list that is not a clinic row", () => {
    const page = readClinicPage({ locations: [null, clinic("a"), "x", { id: 7 }, { id: "b" }], hasMore: false, nextCursor: null }, "");
    expect(page.locations.map((c) => c.id)).toEqual(["a"]);
  });

  it("applies the search itself when the API is too old to (no hasMore in the body)", () => {
    const body = {
      locations: [clinic("a", "Smile Dental Care", "Aarey Road"), clinic("b", "City Eye Clinic", "Film City Road"), clinic("c", "DENTAL Point")],
    };
    expect(readClinicPage(body, "dental").locations.map((c) => c.id)).toEqual(["a", "c"]);
    expect(readClinicPage(body, "dental aarey").locations.map((c) => c.id)).toEqual(["a"]);
    // Nothing matches: the screen's no-match state can appear instead of unrelated rows.
    expect(readClinicPage(body, "zzzz")).toEqual({ locations: [], nextCursor: null, unpaged: true });
    // Marked, so a refresh asks that API for its whole list again, not for "the first 2 rows".
    expect(readClinicPage(body, "dental").unpaged).toBe(true);
    expect(readClinicPage({ ...body, hasMore: false, nextCursor: null }, "dental").unpaged).toBeUndefined();
  });
});

describe("appendClinics", () => {
  it("adds the next page after the rows already shown", () => {
    expect(appendClinics([clinic("a"), clinic("b")], [clinic("c")]).map((c) => c.id)).toEqual(["a", "b", "c"]);
  });

  it("keeps a clinic once if it comes back on a later page", () => {
    expect(appendClinics([clinic("a"), clinic("b")], [clinic("b"), clinic("c"), clinic("c")]).map((c) => c.id)).toEqual(["a", "b", "c"]);
  });
});

describe("clinicCountMessage", () => {
  it("says how many are shown and whether more exist", () => {
    expect(clinicCountMessage({ count: 20, hasMore: true, search: "" })).toBe("Showing the first 20 clinics. More are available.");
    expect(clinicCountMessage({ count: 49, hasMore: false, search: "" })).toBe("Showing all 49 clinics.");
    expect(clinicCountMessage({ count: 1, hasMore: false, search: "aarey" })).toBe('Showing 1 clinic matching "aarey".');
  });

  it("says when nothing matches", () => {
    expect(clinicCountMessage({ count: 0, hasMore: false, search: "zzz" })).toBe(noMatchesMessage("zzz"));
    expect(noMatchesMessage("zzz")).toBe('No clinics match "zzz".');
    expect(clinicCountMessage({ count: 0, hasMore: false, search: "" })).toBe("No clinics are open right now.");
  });

  it("does not call it no match when the only matches are the visitor's own clinics", () => {
    expect(clinicCountMessage({ count: 0, hasMore: false, search: "anash", hidden: 1 })).toBe(onlyOwnClinicsMessage("anash"));
    expect(onlyOwnClinicsMessage("anash")).toBe('The only clinics matching "anash" are ones you already have a ticket at.');
    expect(clinicCountMessage({ count: 0, hasMore: false, search: "", hidden: 1 })).toBe("No other clinics are open right now.");
    // Hidden rows do not change the line while there are rows to offer.
    expect(clinicCountMessage({ count: 5, hasMore: false, search: "", hidden: 1 })).toBe("Showing all 5 clinics.");
  });

  it("leads with what Show more added", () => {
    expect(clinicCountMessage({ count: 40, hasMore: true, search: "", added: 20 })).toBe(
      "20 more clinics loaded. Showing the first 40 clinics. More are available.",
    );
    expect(clinicCountMessage({ count: 49, hasMore: false, search: "", added: 9 })).toBe("9 more clinics loaded. Showing all 49 clinics.");
    expect(clinicCountMessage({ count: 20, hasMore: false, search: "", added: 0 })).toBe("No more clinics loaded. Showing all 20 clinics.");
  });
});
