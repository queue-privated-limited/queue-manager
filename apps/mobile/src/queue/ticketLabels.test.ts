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
  it("names the clinic when only one can be joined", () => {
    expect(joinAlertsLabel(["Aarey Hospital"])).toBe(
      "Text me on SMS and WhatsApp when my turn is near at Aarey Hospital",
    );
  });

  it("says it applies to the next clinic joined when there is a choice", () => {
    expect(joinAlertsLabel(["Aarey Hospital", "Rathi Clinic"])).toBe(
      "Text me on SMS and WhatsApp when my turn is near, for the next clinic I join",
    );
  });

  it("does not name a blank clinic", () => {
    expect(joinAlertsLabel([" "])).toBe(
      "Text me on SMS and WhatsApp when my turn is near, for the next clinic I join",
    );
  });
});
