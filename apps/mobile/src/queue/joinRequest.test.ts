import { describe, expect, it } from "vitest";
import { ACTIVE_TICKET_LIMIT_MESSAGE, JoinQueueRequestSchema, MAX_ACTIVE_TICKETS } from "@qm/shared";
import { alertNote, buildJoinRequest, DEFAULT_ALERTS_ON, joinFailure } from "./joinRequest";

// QM-57: online joins send the visitor's own alert choice, never a hard-coded consent.
describe("buildJoinRequest", () => {
  it("starts with alerts off, so consent is never pre-ticked", () => {
    expect(DEFAULT_ALERTS_ON).toBe(false);
    expect(buildJoinRequest("loc_1", DEFAULT_ALERTS_ON, "qm-loc_1-key-123").smsConsent).toBe(false);
  });

  it("sends smsConsent=false when the visitor hasn't turned alerts on", () => {
    const body = buildJoinRequest("loc_1", false, "qm-loc_1-key-123");
    expect(body.smsConsent).toBe(false);
    expect(JoinQueueRequestSchema.parse(body).smsConsent).toBe(false);
  });

  it("sends smsConsent=true only when the visitor turned alerts on", () => {
    expect(buildJoinRequest("loc_1", true, "qm-loc_1-key-123").smsConsent).toBe(true);
  });
});

describe("alertNote", () => {
  it("says alerts are on only when the entry has consent", () => {
    // QM-68: a second message goes out when the desk calls the ticket.
    expect(alertNote(true, "SMS")).toMatch(/again when you're called/);
    expect(alertNote(false, "SMS")).toMatch(/off/);
    expect(alertNote(undefined, "SMS")).toMatch(/off/);
  });

  // QM-222: launch sends one SMS per alert, not an SMS and a WhatsApp message.
  it.each([
    ["SMS", "We'll send an SMS when your turn is near, and again when you're called."],
    ["WHATSAPP", "We'll send a WhatsApp message when your turn is near, and again when you're called."],
    [null, "We'll send a text message when your turn is near, and again when you're called."],
  ] as const)("names the one channel %s, or a text message when the API doesn't say", (channel, note) => {
    expect(alertNote(true, channel)).toBe(note);
  });
});

// QM-74: the cap's refusal is shown beside the clinic's Join button, in the shared wording.
describe("joinFailure", () => {
  const fallback = "Couldn't join the queue.";

  it("puts the active-ticket cap beside the Join button with the shared message", () => {
    const refusal = { code: "ACTIVE_TICKET_LIMIT", message: "server text", details: { limit: MAX_ACTIVE_TICKETS } };
    expect(joinFailure(refusal, fallback)).toEqual({ message: ACTIVE_TICKET_LIMIT_MESSAGE, atClinic: true });
    expect(ACTIVE_TICKET_LIMIT_MESSAGE).toContain(`up to ${MAX_ACTIVE_TICKETS} tickets`);
  });

  it("shows other refusals with the server's message, at the top as before", () => {
    expect(joinFailure({ code: "QUEUE_CLOSED", message: "Queue is closed for today" }, fallback)).toEqual({
      message: "Queue is closed for today",
      atClinic: false,
    });
  });

  // QM-214: alerts need a verified phone; the refusal points to Profile, where the phone is verified.
  it("offers Profile for an unverified phone, with the server's message", () => {
    const message = "Verify your phone on the Profile tab to get text alerts, or join without them.";
    expect(joinFailure({ code: "PHONE_NOT_VERIFIED", message }, fallback)).toEqual({ message, atClinic: false, toProfile: true });
  });

  it("falls back when the answer has no usable message", () => {
    expect(joinFailure({ code: null, message: "" }, fallback)).toEqual({ message: fallback, atClinic: false });
    expect(joinFailure({ code: "X", message: "" }, fallback)).toEqual({ message: fallback, atClinic: false });
  });
});
