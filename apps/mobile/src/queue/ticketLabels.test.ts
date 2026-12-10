import { describe, expect, it } from "vitest";
import { joinAlertsLabel, leaveQueueLabel, stayInQueueLabel } from "./ticketLabels";

// QM-77: a visitor can hold several tickets, so each ticket control names its clinic and token.
describe("ticket control labels", () => {
  const ticket = { locationName: "Apollo Andheri", tokenNumber: 12 };

  it("names the clinic and token on Leave queue", () => {
    expect(leaveQueueLabel(ticket)).toBe("Leave queue at Apollo Andheri, token 12");
  });

  it("names the clinic and token on Stay in the queue", () => {
    expect(stayInQueueLabel(ticket)).toBe("Stay in the queue at Apollo Andheri, token 12");
  });

  it("starts with the visible button text (label in name)", () => {
    expect(leaveQueueLabel(ticket).startsWith("Leave queue")).toBe(true);
    expect(stayInQueueLabel(ticket).startsWith("Stay in the queue")).toBe(true);
  });

  it.each([null, undefined, "", "   "])("falls back to the token alone when the clinic name is %j", (locationName) => {
    expect(leaveQueueLabel({ locationName, tokenNumber: 3 })).toBe("Leave queue, token 3");
    expect(stayInQueueLabel({ locationName, tokenNumber: 3 })).toBe("Stay in the queue, token 3");
  });

  it("trims the clinic name", () => {
    expect(leaveQueueLabel({ locationName: "  Rathi Clinic ", tokenNumber: 7 })).toBe(
      "Leave queue at Rathi Clinic, token 7",
    );
  });
});

describe("join alerts switch label", () => {
  const nextClinic = "Text me when my turn is near, for the next clinic I join, by SMS and WhatsApp";

  it("names the clinic when it is the only one that can be joined", () => {
    expect(joinAlertsLabel(["Aarey Hospital"], false)).toBe(
      "Text me when my turn is near, at Aarey Hospital, by SMS and WhatsApp",
    );
  });

  it("says it applies to the next clinic joined when there is a choice", () => {
    expect(joinAlertsLabel(["Aarey Hospital", "Rathi Clinic"], false)).toBe(nextClinic);
  });

  it("does not name the one loaded clinic while more can be loaded", () => {
    expect(joinAlertsLabel(["Aarey Hospital"], true)).toBe(nextClinic);
  });

  it("does not name a blank clinic", () => {
    expect(joinAlertsLabel([" "], false)).toBe(nextClinic);
  });

  it("starts with the visible switch text (label in name)", () => {
    for (const label of [joinAlertsLabel(["Aarey Hospital"], false), nextClinic]) {
      expect(label.startsWith("Text me when my turn is near")).toBe(true);
    }
  });
});
