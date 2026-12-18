import { describe, expect, it } from "vitest";
import type { ProfileResponse } from "@qm/shared";
import { alertChannel } from "../clinic/clinicProfile";
import { privacyPolicy } from "../legal/privacyPolicy";
import {
  alertChannelName,
  joinAlertsNote,
  profilePhoneHint,
  REGISTER_PHONE_HINT,
  ticketAlertsNote,
  walkInPhoneHint,
} from "./alertCopy";
import { alertNote } from "./joinRequest";
import { joinAlertsLabel, ticketAlertsLabel, walkInAlertsSwitchText } from "./ticketLabels";

const user = {
  id: "user-1",
  name: "Visitor",
  email: "visitor@example.test",
  role: "USER",
  phone: "+919876543210",
  organizationId: null,
  organizationName: null,
  organizationReviewStatus: null,
} as const;

// QM-222: alerts go out on one text channel (QM-213), named by GET /auth/me's alerts.channel.
describe("the alert channel from /auth/me", () => {
  it.each([
    ["SMS", { user, alerts: { sms: true, channel: "SMS" } }, "SMS"],
    ["WHATSAPP", { user, alerts: { sms: true, channel: "WHATSAPP" } }, "WHATSAPP"],
    ["an API that predates the channel", { user, alerts: { sms: true } }, null],
    ["an API that predates alerts", { user }, null],
    ["a profile that can't be read", null, null],
  ] as const)("reads %s", (_case, profile, channel) => {
    expect(alertChannel(profile as ProfileResponse | null)).toBe(channel);
  });
});

describe("alert copy names the one channel", () => {
  it.each([
    ["SMS", "SMS"],
    ["WHATSAPP", "WhatsApp"],
    [null, "text message"],
  ] as const)("calls %s %j", (channel, name) => {
    expect(alertChannelName(channel)).toBe(name);
  });

  it("says SMS for the SMS channel", () => {
    expect(joinAlertsNote("SMS")).toBe("By SMS to the phone number on your profile, for the next queue you join");
    expect(ticketAlertsNote("SMS")).toBe("By SMS to the phone number on your profile, for this visit");
    expect(walkInPhoneHint("SMS")).toBe("Needed only for turn alerts by SMS. Indian numbers don't need +91.");
    expect(profilePhoneHint(true, "SMS")).toBe("We send turn alerts here by SMS. Indian numbers don't need +91.");
    expect(profilePhoneHint(false, "SMS")).toBe("Add your phone to join queues and get turn alerts by SMS.");
  });

  it("says WhatsApp for the WhatsApp channel", () => {
    expect(joinAlertsNote("WHATSAPP")).toBe(
      "By WhatsApp to the phone number on your profile, for the next queue you join",
    );
    expect(ticketAlertsNote("WHATSAPP")).toBe("By WhatsApp to the phone number on your profile, for this visit");
  });

  it("says a text message when the API doesn't name the channel", () => {
    expect(joinAlertsNote(null)).toBe(
      "By text message to the phone number on your profile, for the next queue you join",
    );
    expect(ticketAlertsNote(null)).toBe("By text message to the phone number on your profile, for this visit");
    expect(walkInPhoneHint(null)).toBe("Needed only for turn alerts by text message. Indian numbers don't need +91.");
    expect(profilePhoneHint(true, null)).toBe("We send turn alerts here by text message. Indian numbers don't need +91.");
    expect(REGISTER_PHONE_HINT).toBe("For turn alerts by text message. Indian numbers don't need +91.");
  });

  // The privacy policy says one SMS per alert; no copy may promise a second channel.
  it("never promises SMS and WhatsApp together, matching the privacy policy", () => {
    const policy = privacyPolicy.sections.flatMap((s) => [s.heading, ...s.paragraphs, ...(s.bullets ?? [])]).join("\n");
    expect(policy).toMatch(/one SMS to your phone number/);
    expect(policy).not.toMatch(/SMS and WhatsApp|SMS or WhatsApp/);
    for (const channel of ["SMS", "WHATSAPP", null] as const) {
      const copy = [
        joinAlertsNote(channel),
        ticketAlertsNote(channel),
        walkInPhoneHint(channel),
        profilePhoneHint(true, channel),
        profilePhoneHint(false, channel),
        REGISTER_PHONE_HINT,
        alertNote(true, channel),
        joinAlertsLabel(["Aarey Hospital"], false, channel),
        ticketAlertsLabel({ locationName: "Aarey Hospital", tokenNumber: 3 }, channel),
        walkInAlertsSwitchText(channel),
      ];
      for (const text of copy) expect(text).not.toMatch(/SMS and WhatsApp|SMS or WhatsApp|WhatsApp.*SMS|SMS.*WhatsApp/);
    }
  });
});
