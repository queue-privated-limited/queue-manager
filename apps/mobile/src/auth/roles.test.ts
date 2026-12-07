import { describe, expect, it } from "vitest";
import { RoleSchema } from "@qm/shared";
import { getTabsForRole } from "./roles";

describe("@qm/mobile shared role & navigation", () => {
  it("exposes all 3 Queue Manager roles", () => {
    expect(RoleSchema.options).toEqual(["USER", "OPERATOR", "SERVICE_PROVIDER"]);
  });

  it("maps role-specific home tabs per UX-flow.drawio", () => {
    expect(getTabsForRole("USER")).toEqual(["Queue", "Profile"]);
    expect(getTabsForRole("OPERATOR")).toEqual(["Queue", "Profile"]);
    // QM-67: only the provider manages the clinic (locations, opening, staff).
    expect(getTabsForRole("SERVICE_PROVIDER")).toEqual(["Queue", "Clinic", "Insights", "Profile"]);
  });
});
