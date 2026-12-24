import { describe, expect, it } from "vitest";
import {
  aheadCountLabel,
  aheadOfYouText,
  joinAlertsLabel,
  leaveQueueLabel,
  stayInQueueLabel,
  ticketAlertsLabel,
  tokenRingLabel,
  tokenRowLabel,
  walkInAlertsLabel,
  walkInAlertsSwitchText,
} from "./ticketLabels";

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
  const nextClinic = "Text me when my turn is near, for the next clinic I join, by SMS";

  it("names the clinic when it is the only one that can be joined", () => {
    expect(joinAlertsLabel(["Aarey Hospital"], false, "SMS")).toBe(
      "Text me when my turn is near, at Aarey Hospital, by SMS",
    );
  });

  it("says it applies to the next clinic joined when there is a choice", () => {
    expect(joinAlertsLabel(["Aarey Hospital", "Rathi Clinic"], false, "SMS")).toBe(nextClinic);
  });

  it("does not name the one loaded clinic while more can be loaded", () => {
    expect(joinAlertsLabel(["Aarey Hospital"], true, "SMS")).toBe(nextClinic);
  });

  it("does not name a blank clinic", () => {
    expect(joinAlertsLabel([" "], false, "SMS")).toBe(nextClinic);
  });

  it("starts with the visible switch text (label in name)", () => {
    for (const label of [joinAlertsLabel(["Aarey Hospital"], false, "SMS"), nextClinic]) {
      expect(label.startsWith("Text me when my turn is near")).toBe(true);
    }
  });

  // QM-222: the label names the one channel alerts use, never "SMS and WhatsApp".
  it.each([
    ["SMS", "by SMS"],
    ["WHATSAPP", "by WhatsApp"],
    [null, "by text message"],
  ] as const)("names the channel %s, or says a text message when the API doesn't say", (channel, by) => {
    expect(joinAlertsLabel(["Aarey Hospital"], false, channel)).toBe(`Text me when my turn is near, at Aarey Hospital, ${by}`);
  });
});

// QM-75, QM-222: the ticket's own switch names its clinic and token, then the one channel.
describe("ticket alerts switch label", () => {
  const ticket = { locationName: "Main Street Clinic", tokenNumber: 6 };

  it.each([
    ["SMS", "by SMS"],
    ["WHATSAPP", "by WhatsApp"],
    [null, "by text message"],
  ] as const)("names the clinic, token and channel %s", (channel, by) => {
    expect(ticketAlertsLabel(ticket, channel)).toBe(`Text me when my turn is near at Main Street Clinic, token 6, ${by}`);
  });
});

// QM-141: TalkBack stopped on the bare count "3", then on "people ahead of you", after the token
// ring had already read the count. The row is now one element and the ring no longer says it.
describe("people ahead row label", () => {
  it.each([
    [0, "0 people ahead of you", "people ahead of you"],
    [1, "1 person ahead of you", "person ahead of you"],
    [3, "3 people ahead of you", "people ahead of you"],
  ])("reads %i as %j, matching the visible count and text", (ahead, label, visible) => {
    expect(aheadOfYouText(ahead)).toBe(visible);
    expect(aheadCountLabel(ahead)).toBe(label);
    expect(aheadCountLabel(ahead)).toBe(`${ahead} ${aheadOfYouText(ahead)}`);
  });
});

describe("token ring label", () => {
  it("names the token and the wait without repeating the count the row below reads", () => {
    const label = tokenRingLabel({ tokenNumber: 4, aheadNow: 3, percent: 0 });
    expect(label).toBe("Token 4. 0% of the wait done.");
    expect(label).not.toMatch(/ahead/);
  });

  it("says it's nearly your turn when no one is ahead", () => {
    expect(tokenRingLabel({ tokenNumber: 4, aheadNow: 0, percent: 100 })).toBe(
      "Token 4. It's your turn or almost your turn.",
    );
  });
});

// QM-141: the desk's queue and missed rows stopped on the bare token number before the name.
describe("desk row label", () => {
  it("reads the token, then the row's text, as one item", () => {
    expect(tokenRowLabel(12, ["Ravi Kumar", "Walk-in, Male, 34 yrs", "Waiting"])).toBe(
      "Token 12, Ravi Kumar, Walk-in, Male, 34 yrs, Waiting",
    );
  });

  it("skips empty parts", () => {
    expect(tokenRowLabel(5, ["Asha", "", null, undefined, "  ", "Called"])).toBe("Token 5, Asha, Called");
  });
});

// QM-133: the note beside the walk-in consent switch is read with the switch.
describe("walk-in alerts switch label", () => {
  it("starts with the switch's visible text, then reads the note", () => {
    expect(walkInAlertsLabel("Text alerts start once your clinic is approved.", "SMS")).toBe(
      "Visitor agrees to turn alerts by SMS. Text alerts start once your clinic is approved.",
    );
  });

  it("is the visible text alone without a note", () => {
    expect(walkInAlertsLabel(null, "SMS")).toBe("Visitor agrees to turn alerts by SMS");
  });

  // QM-222: the switch names the one channel alerts use, and its label follows the visible text.
  it.each([
    ["SMS", "Visitor agrees to turn alerts by SMS"],
    ["WHATSAPP", "Visitor agrees to turn alerts by WhatsApp"],
    [null, "Visitor agrees to turn alerts by text message"],
  ] as const)("names the channel %s in the visible text and the label", (channel, text) => {
    expect(walkInAlertsSwitchText(channel)).toBe(text);
    expect(walkInAlertsLabel(null, channel)).toBe(text);
  });
});
