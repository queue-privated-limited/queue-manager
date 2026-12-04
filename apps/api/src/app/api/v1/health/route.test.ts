import { describe, expect, it } from "vitest";
import { HealthResponseSchema } from "@qm/shared";
import pkg from "../../../../../package.json";
import { GET } from "./route";

describe("GET /api/v1/health", () => {
  it("returns 200 with a valid HealthResponse payload", async () => {
    const response = await GET();
    expect(response.status).toBe(200);

    const body = await response.json();
    const parsed = HealthResponseSchema.safeParse(body);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.status).toBe("ok");
      expect(parsed.data.service).toBe("queue-manager-api");
    }
  });

  it("reports the API package version so releases can be verified live", async () => {
    const body = await (await GET()).json();
    expect(body.version).toBe(pkg.version);
  });
});
