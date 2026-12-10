import { describe, expect, it } from "vitest";
import {
  VISITOR_VISIBLE_LOCATION,
  VISITOR_VISIBLE_ORGANIZATION,
  isOrganizationVisibleToVisitors,
  isVisibleToVisitors,
} from "./visibility";

// QM-81: one rule for every visitor path: the location and its clinic exist, and the clinic is approved.
describe("visitor visibility (QM-81)", () => {
  it("as a query: location not deleted, clinic not deleted and approved", () => {
    expect(VISITOR_VISIBLE_ORGANIZATION).toEqual({ deletedAt: null, reviewStatus: "APPROVED" });
    expect(VISITOR_VISIBLE_LOCATION).toEqual({
      deletedAt: null,
      organization: { deletedAt: null, reviewStatus: "APPROVED" },
    });
  });

  it("as a check on a row read by hand (the join's locked row)", () => {
    const visible = { deletedAt: null, organizationDeletedAt: null, reviewStatus: "APPROVED" };
    expect(isVisibleToVisitors(visible)).toBe(true);
    for (const reviewStatus of ["PENDING", "REJECTED", "SUSPENDED"]) {
      expect(isVisibleToVisitors({ ...visible, reviewStatus }), reviewStatus).toBe(false);
    }
    expect(isVisibleToVisitors({ ...visible, deletedAt: new Date() })).toBe(false);
    expect(isVisibleToVisitors({ ...visible, organizationDeletedAt: new Date() })).toBe(false);
  });

  it("for a clinic on its own", () => {
    expect(isOrganizationVisibleToVisitors({ deletedAt: null, reviewStatus: "APPROVED" })).toBe(true);
    expect(isOrganizationVisibleToVisitors({ deletedAt: null, reviewStatus: "PENDING" })).toBe(false);
    expect(isOrganizationVisibleToVisitors({ deletedAt: new Date(), reviewStatus: "APPROVED" })).toBe(false);
  });
});
