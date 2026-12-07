import { describe, expect, it } from "vitest";
import { QUEUE_STREAM_MAX_LOCATIONS } from "@qm/shared";
import { eventTouchesClinicList, watchedLocationIds } from "./watchedLocations";

const NOW = new Date("2026-12-08T10:00:00.000Z");

function ticket(locationId: string, status: string, overrides: { queueDate?: string; updatedAt?: string } = {}) {
  return {
    locationId,
    status: status as "WAITING",
    queueDate: overrides.queueDate ?? "2026-12-08",
    createdAt: "2026-12-08T08:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-08T09:00:00.000Z",
  };
}

describe("watchedLocationIds", () => {
  // QM-90: the desk at clinic A started the visitor's token, and the phone still showed "Waiting"
  // there, because only the newest ticket's clinic (B) was listened to.
  it("watches every clinic the visitor holds an active ticket at, not just the newest", () => {
    const entries = [ticket("clinic_b", "WAITING"), ticket("clinic_a", "WAITING")];
    expect(watchedLocationIds(entries, NOW)).toEqual(["clinic_a", "clinic_b"]);
  });

  // QM-91: marked no-show, then brought back by the desk. With no active ticket nothing was
  // listened to, so the phone stayed on "You were marked as missed".
  it("keeps watching a clinic after a no-show there, so being brought back arrives", () => {
    expect(watchedLocationIds([ticket("clinic_a", "NO_SHOW")], NOW)).toEqual(["clinic_a"]);
  });

  it("keeps watching after any ending the desk can undo the same day", () => {
    for (const status of ["COMPLETED", "CANCELLED", "NO_SHOW"]) {
      expect(watchedLocationIds([ticket("clinic_a", status)], NOW)).toEqual(["clinic_a"]);
    }
  });

  it("stops watching a clinic once the visit there is older than the recent-visit notice", () => {
    const old = ticket("clinic_old", "COMPLETED", { queueDate: "2026-12-01" });
    expect(watchedLocationIds([old], NOW)).toEqual([]);
    expect(watchedLocationIds([old, ticket("clinic_a", "WAITING")], NOW)).toEqual(["clinic_a"]);
  });

  it("is empty without tickets", () => {
    expect(watchedLocationIds([], NOW)).toEqual([]);
  });

  it("names a clinic once, in an order that does not depend on the order of the tickets", () => {
    const a = ticket("clinic_a", "WAITING");
    const a2 = ticket("clinic_a", "NO_SHOW");
    const b = ticket("clinic_b", "NOTIFIED");
    expect(watchedLocationIds([a, a2, b], NOW)).toEqual(["clinic_a", "clinic_b"]);
    expect(watchedLocationIds([b, a2, a], NOW)).toEqual(["clinic_a", "clinic_b"]);
  });

  it("stays within what one stream may name, keeping active tickets, then the latest endings", () => {
    const ended = Array.from({ length: QUEUE_STREAM_MAX_LOCATIONS + 2 }, (_, i) =>
      ticket(`ended_${String(i).padStart(2, "0")}`, "COMPLETED", {
        updatedAt: `2026-12-08T09:${String(i).padStart(2, "0")}:00.000Z`,
      }),
    );
    const watched = watchedLocationIds([...ended, ticket("zz_active", "WAITING")], NOW);
    expect(watched).toHaveLength(QUEUE_STREAM_MAX_LOCATIONS);
    expect(watched).toContain("zz_active");
    // The two that ended longest ago are the ones left to the periodic re-read.
    expect(watched).not.toContain("ended_00");
    expect(watched).not.toContain("ended_01");
  });
});

// QM-102: every phone behind one address shares the public clinic list's rate limit, so listening
// to more clinics must not mean re-reading that list more often.
describe("eventTouchesClinicList", () => {
  const entries = [ticket("clinic_active", "WAITING"), ticket("clinic_ended", "NO_SHOW")];
  const event = (...locationIds: string[]) => ({ cause: "event" as const, locationIds });

  it("re-reads the list for an update at a clinic the visitor is waiting at, as before", () => {
    expect(eventTouchesClinicList(event("clinic_active"), entries)).toBe(true);
    expect(eventTouchesClinicList(event("clinic_ended", "clinic_active"), entries)).toBe(true);
  });

  it("does not re-read the list for an update at a clinic watched only because a visit ended there", () => {
    expect(eventTouchesClinicList(event("clinic_ended"), entries)).toBe(false);
    expect(eventTouchesClinicList(event("clinic_ended"), [ticket("clinic_ended", "COMPLETED")])).toBe(false);
  });

  it("never re-reads the list for a catch-up or the periodic check", () => {
    expect(eventTouchesClinicList({ cause: "resync" }, entries)).toBe(false);
  });

  it("re-reads the list for an update that does not say where it came from", () => {
    expect(eventTouchesClinicList(event(), entries)).toBe(true);
  });
});
