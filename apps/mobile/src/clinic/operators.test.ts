import { describe, expect, it } from "vitest";
import type { OperatorDto } from "@qm/shared";
import {
  buildInviteRequest,
  canResendInvite,
  inviteOutcomeMessage,
  operatorStatusText,
  withOperator,
} from "./operators";

const operator = (over: Partial<OperatorDto> = {}): OperatorDto => ({
  id: "usr_1",
  name: "Meera",
  email: "meera@clinic.example",
  status: "ACTIVE",
  ...over,
});

// QM-67: the provider invites, lists and removes operators from the Clinic tab.
describe("buildInviteRequest", () => {
  it("trims the name and lower-cases the email, and sends no password", () => {
    expect(buildInviteRequest("loc_1", { name: " Meera ", email: " Meera@Clinic.Example " })).toEqual({
      ok: true,
      body: { locationId: "loc_1", name: "Meera", email: "meera@clinic.example" },
    });
  });

  it("puts a plain message next to each field that is wrong", () => {
    expect(buildInviteRequest("loc_1", { name: "M", email: "not-an-email" })).toEqual({
      ok: false,
      errors: {
        name: "Enter their name, at least 2 characters.",
        email: "Enter a valid email address, such as desk@clinic.com.",
      },
    });
    expect(buildInviteRequest("loc_1", { name: "Meera", email: "" })).toEqual({
      ok: false,
      errors: { email: "Enter a valid email address, such as desk@clinic.com." },
    });
  });
});

describe("operator status", () => {
  it("says nothing for an operator who has set a password, and offers no new link", () => {
    expect(operatorStatusText("ACTIVE")).toBeNull();
    expect(canResendInvite("ACTIVE")).toBe(false);
  });

  it("explains a pending or expired invite and offers a new link", () => {
    expect(operatorStatusText("INVITE_PENDING")).toMatch(/have not set a password yet/);
    expect(operatorStatusText("INVITE_EXPIRED")).toMatch(/No working invite link/);
    expect(canResendInvite("INVITE_PENDING")).toBe(true);
    expect(canResendInvite("INVITE_EXPIRED")).toBe(true);
  });
});

describe("inviteOutcomeMessage", () => {
  it("says what happened for each outcome", () => {
    expect(inviteOutcomeMessage("INVITE_SENT", operator())).toBe(
      "Invite sent to meera@clinic.example. The link to set a password works once and expires in 72 hours. If it is not used by then, the invite is cancelled.",
    );
    expect(inviteOutcomeMessage("INVITE_NOT_SENT", operator())).toMatch(/could not be sent. Use Send new link/);
    expect(inviteOutcomeMessage("ASSIGNED", operator())).toBe("Meera already has an account and can now run this queue.");
  });
});

describe("withOperator", () => {
  it("adds a new operator in name order and replaces one already listed", () => {
    const list = [operator({ id: "usr_2", name: "Zoya" })];
    const added = withOperator(list, operator({ status: "INVITE_EXPIRED" }));
    expect(added.map((o) => o.name)).toEqual(["Meera", "Zoya"]);
    const resent = withOperator(added, operator({ status: "INVITE_PENDING" }));
    expect(resent).toHaveLength(2);
    expect(resent[0]!.status).toBe("INVITE_PENDING");
  });
});
