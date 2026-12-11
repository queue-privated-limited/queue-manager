import { describe, expect, it } from "vitest";
import { buildLocationRequest, closeDayMessage, queueDayStatus, reopenedMessage, type LocationForm } from "./clinicForms";

const form = (over: Partial<LocationForm> = {}): LocationForm => ({
  name: " Andheri West OPD ",
  address: "",
  notifyThresholdText: "2",
  ...over,
});

// QM-67: the provider creates and edits locations from the Clinic tab.
describe("buildLocationRequest", () => {
  it("builds a new location in the device's time zone, leaving an empty address out", () => {
    expect(buildLocationRequest(form(), { mode: "create", timezone: "Asia/Kolkata" })).toEqual({
      ok: true,
      body: { name: "Andheri West OPD", notifyThreshold: 2, timezone: "Asia/Kolkata" },
    });
  });

  it("falls back to the API's default time zone when the device's can't be used", () => {
    for (const timezone of [undefined, "Not/AZone"]) {
      expect(buildLocationRequest(form(), { mode: "create", timezone })).toEqual({
        ok: true,
        body: { name: "Andheri West OPD", notifyThreshold: 2, timezone: "Asia/Kolkata" },
      });
    }
  });

  it("clears the address on edit when it is emptied, and never changes the time zone", () => {
    expect(buildLocationRequest(form({ address: "  " }), { mode: "update" })).toEqual({
      ok: true,
      body: { name: "Andheri West OPD", address: null, notifyThreshold: 2 },
    });
    expect(buildLocationRequest(form({ address: " 12 Link Road " }), { mode: "update" })).toEqual({
      ok: true,
      body: { name: "Andheri West OPD", address: "12 Link Road", notifyThreshold: 2 },
    });
  });

  it("reports each problem next to its field", () => {
    const result = buildLocationRequest(form({ name: " ", address: "x", notifyThresholdText: "0" }), {
      mode: "create",
      timezone: "Asia/Kolkata",
    });
    expect(result).toEqual({
      ok: false,
      errors: {
        name: "Enter a name of at least 2 characters.",
        address: "Enter at least 2 characters, or leave the address empty.",
        notifyThreshold: "Enter a whole number from 1 to 20.",
      },
    });
  });

  it.each(["", "abc", "2.5", "21"])("rejects %j as the alert distance", (notifyThresholdText) => {
    const result = buildLocationRequest(form({ notifyThresholdText }), { mode: "update" });
    expect(result).toMatchObject({ ok: false, errors: { notifyThreshold: "Enter a whole number from 1 to 20." } });
  });
});

describe("queueDayStatus", () => {
  it("is open when the switch is on and the day wasn't closed", () => {
    expect(queueDayStatus({ isQueueOpen: true, closedForToday: false })).toEqual({
      state: "open",
      text: "Open. Visitors can join the queue.",
    });
  });

  it("says a closed day opens again tomorrow", () => {
    expect(queueDayStatus({ isQueueOpen: true, closedForToday: true })).toEqual({
      state: "closedForToday",
      text: "Closed for today. Opens again tomorrow.",
    });
  });

  // Reopening the day would not help here: only the provider's switch opens the queue.
  it("puts the provider's switch first when it is off", () => {
    expect(queueDayStatus({ isQueueOpen: false, closedForToday: true }).state).toBe("notAccepting");
    expect(queueDayStatus({ isQueueOpen: false, closedForToday: false })).toEqual({
      state: "notAccepting",
      text: "Not accepting new patients.",
    });
  });

  // QM-135: an open queue in a clinic visitors can't see must not say visitors can join it.
  it("says visitors can join only once the clinic is approved", () => {
    const open = { isQueueOpen: true, closedForToday: false };
    for (const status of ["APPROVED", null, undefined] as const) {
      expect(queueDayStatus(open, status).text).toBe("Open. Visitors can join the queue.");
    }
    expect(queueDayStatus(open, "PENDING")).toEqual({
      state: "open",
      text: "Open. Visitors can join once your clinic is approved.",
    });
    for (const status of ["REJECTED", "SUSPENDED"] as const) {
      expect(queueDayStatus(open, status)).toEqual({
        state: "open",
        text: "Open, but visitors can't see your clinic, so they can't join.",
      });
    }
  });
});

describe("reopenedMessage", () => {
  const accepting = { isQueueOpen: true };

  it("says visitors can join again only when they can see the clinic (QM-135)", () => {
    for (const status of ["APPROVED", null, undefined] as const) {
      expect(reopenedMessage(accepting, status)).toBe("Reopened. Visitors can join again.");
    }
    expect(reopenedMessage(accepting, "PENDING")).toBe("Reopened. Visitors can join once your clinic is approved.");
    for (const status of ["REJECTED", "SUSPENDED"] as const) {
      expect(reopenedMessage(accepting, status)).toBe("Reopened, but visitors can't see your clinic, so they can't join.");
    }
  });

  it("says no one can join while the Accepting patients switch is off, whatever the review status (QM-137)", () => {
    for (const status of ["APPROVED", "PENDING", "REJECTED", "SUSPENDED", null, undefined] as const) {
      expect(reopenedMessage({ isQueueOpen: false }, status)).toBe(
        "Reopened, but not accepting new patients until Accepting patients is turned on.",
      );
    }
  });
});

describe("closeDayMessage", () => {
  it("says how many waiting tickets were expired", () => {
    expect(closeDayMessage(0)).toBe("Closed for today. No one was waiting.");
    expect(closeDayMessage(1)).toBe("Closed for today. 1 waiting ticket was expired.");
    expect(closeDayMessage(4)).toBe("Closed for today. 4 waiting tickets were expired.");
  });
});
