import { describe, expect, it } from "vitest";
import { RoleSchema } from "@qm/shared";

describe("@qm/mobile shared role integration", () => {
  it("exposes all 3 Queue Manager roles", () => {
    expect(RoleSchema.options).toEqual(["USER", "OPERATOR", "SERVICE_PROVIDER"]);
  });
});
