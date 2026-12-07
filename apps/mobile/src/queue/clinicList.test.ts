import { describe, expect, it } from "vitest";
import { LOCATION_SEARCH_MAX_LENGTH, LocationListQuerySchema, type ServiceLocationDto } from "@qm/shared";
import {
  appendClinics,
  clinicCountMessage,
  clinicListPath,
  noMatchesMessage,
  normalizeSearch,
  readClinicPage,
  refreshPageSizes,
} from "./clinicList";

function clinic(id: string, name = `Clinic ${id}`): ServiceLocationDto {
  return {
    id,
    organizationId: "org_1",
    name,
    address: null,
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
    expect(readClinicPage({ locations: [clinic("a")], hasMore: true, nextCursor: "next" })).toEqual({
      locations: [clinic("a")],
      nextCursor: "next",
    });
    expect(readClinicPage({ locations: [clinic("a")], hasMore: false, nextCursor: null }).nextCursor).toBeNull();
  });

  it("reads an older API's body, or a broken one, as a last page", () => {
    expect(readClinicPage({ locations: [clinic("a")] })).toEqual({ locations: [clinic("a")], nextCursor: null });
    expect(readClinicPage({ hasMore: true })).toEqual({ locations: [], nextCursor: null });
    expect(readClinicPage(null)).toEqual({ locations: [], nextCursor: null });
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

  it("leads with what Show more added", () => {
    expect(clinicCountMessage({ count: 40, hasMore: true, search: "", added: 20 })).toBe(
      "20 more clinics loaded. Showing the first 40 clinics. More are available.",
    );
    expect(clinicCountMessage({ count: 49, hasMore: false, search: "", added: 9 })).toBe("9 more clinics loaded. Showing all 49 clinics.");
    expect(clinicCountMessage({ count: 20, hasMore: false, search: "", added: 0 })).toBe("No more clinics loaded. Showing all 20 clinics.");
  });
});
