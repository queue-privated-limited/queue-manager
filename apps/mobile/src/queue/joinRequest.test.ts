import { describe, expect, it } from "vitest";
import { JoinQueueRequestSchema } from "@qm/shared";
import { alertNote, buildJoinRequest, DEFAULT_ALERTS_ON } from "./joinRequest";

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
    expect(alertNote(true)).toMatch(/SMS and WhatsApp/);
    // QM-68: a second message goes out when the desk calls the ticket.
    expect(alertNote(true)).toMatch(/again when you're called/);
    expect(alertNote(false)).toMatch(/off/);
    expect(alertNote(undefined)).toMatch(/off/);
  });
});
