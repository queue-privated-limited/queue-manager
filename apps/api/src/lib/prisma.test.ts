import { describe, expect, it } from "vitest";
import { RoleSchema } from "@qm/shared";
import { Role } from "../../generated/prisma/client";

describe("Prisma schema & @qm/shared alignment", () => {
  it("matches Role enum values between Prisma and @qm/shared", () => {
    expect(Object.values(Role)).toEqual(RoleSchema.options);
  });
});
