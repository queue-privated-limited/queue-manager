import { afterEach, describe, expect, it } from "vitest";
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

  // QM-61: the deploy workflow waits until production serves exactly the migrated commit.
  describe("commit", () => {
    const saved = process.env.RENDER_GIT_COMMIT;
    afterEach(() => {
      if (saved === undefined) delete process.env.RENDER_GIT_COMMIT;
      else process.env.RENDER_GIT_COMMIT = saved;
    });

    it("reports the deployed commit from Render's RENDER_GIT_COMMIT", async () => {
      process.env.RENDER_GIT_COMMIT = "4ac17baab00018b78b238185beaf7f33bffb2d12";
      expect((await (await GET()).json()).commit).toBe("4ac17baab00018b78b238185beaf7f33bffb2d12");
    });

    it("omits the commit when not running on Render", async () => {
      delete process.env.RENDER_GIT_COMMIT;
      expect((await (await GET()).json()).commit).toBeUndefined();
    });
  });
});
