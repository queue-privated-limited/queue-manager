import { describe, expect, it } from "vitest";
import type { Api, Location } from "./api";
import { LEFTOVER_MIN_AGE_MS, deleteOldLeftovers, isRecent, ticketsToCancel } from "./globalSetup";

const NOW = Date.parse("2026-12-18T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

/** An Api double: lists `locations` for the owner and records every DELETE. */
function fakeApi(locations: Location[]) {
  const deleted: string[] = [];
  const api = {
    async ok(method: string, path: string) {
      if (method === "GET" && path.startsWith("/locations?mine=true")) return { locations };
      if (method === "DELETE") {
        deleted.push(path);
        return { deleted: true };
      }
      throw new Error(`unexpected ${method} ${path}`);
    },
  } as unknown as Api;
  return { api, deleted };
}

describe("setup keeps a concurrent run's data (QM-155)", () => {
  it("treats a location younger than 45 minutes, or of unknown age, as in use", () => {
    expect(LEFTOVER_MIN_AGE_MS).toBe(45 * 60_000);
    expect(isRecent({ id: "a", name: "E2E x visit", createdAt: ago(44) }, NOW)).toBe(true);
    expect(isRecent({ id: "a", name: "E2E x visit", createdAt: ago(45) }, NOW)).toBe(false);
    expect(isRecent({ id: "a", name: "E2E x visit", createdAt: ago(600) }, NOW)).toBe(false);
    // A clock ahead of ours, a missing or an unreadable date: kept, never deleted by mistake.
    expect(isRecent({ id: "a", name: "E2E x visit", createdAt: ago(-5) }, NOW)).toBe(true);
    expect(isRecent({ id: "a", name: "E2E x visit" }, NOW)).toBe(true);
    expect(isRecent({ id: "a", name: "E2E x visit", createdAt: "yesterday" }, NOW)).toBe(true);
  });

  it("deletes only E2E leftovers at least 45 minutes old, and names the recent ones it kept", async () => {
    const { api, deleted } = fakeApi([
      { id: "old-visit", name: "E2E 100-1 visit", createdAt: ago(90) },
      { id: "old-owner", name: "E2E 100-1 owner", createdAt: ago(46) },
      { id: "ci-desk", name: "E2E 200-1 desk", createdAt: ago(10) },
      { id: "local-visit", name: "E2E local-ab12cd34 visit", createdAt: ago(1) },
      { id: "demo", name: "Aarey Hospital", createdAt: ago(10_000) },
    ]);
    const { removed, inUse } = await deleteOldLeftovers(api, NOW);
    expect(deleted).toEqual(["/locations/old-visit", "/locations/old-owner"]);
    expect(removed).toBe(2);
    expect([...inUse]).toEqual(["E2E 200-1 desk", "E2E local-ab12cd34 visit"]);
  });

  it("cancels every active ticket of the suite's visitor, except at another run's E2E locations (QM-200)", () => {
    const entries = [
      { id: "1", status: "WAITING", locationName: "E2E 100-1 visit" },
      { id: "2", status: "CALLED", locationName: "E2E 200-1 visit" },
      { id: "3", status: "IN_PROGRESS", locationName: "E2E 300-1 visit" },
      { id: "4", status: "COMPLETED", locationName: "E2E 100-1 visit" },
      // The suite owns its visitor: a ticket elsewhere would turn the visitor journey's last
      // screen into "Other open queues", so it goes too.
      { id: "5", status: "WAITING", locationName: "Sai Prakash Clinic" },
      { id: "6", status: "CANCELLED", locationName: "Aarey Hospital" },
    ];
    expect(ticketsToCancel(entries, new Set(["E2E 200-1 visit"])).map((entry) => entry.id)).toEqual(["1", "3", "5"]);
  });
});
