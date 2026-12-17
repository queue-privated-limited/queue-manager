import { describe, expect, it } from "vitest";
import type { OrganizationReviewStatus } from "@qm/shared";
import { createApiClient } from "../api/qmApi";
import { loadClinicProfile } from "./clinicProfile";
import { queueDayStatus, reopenedMessage } from "./clinicForms";

// An operator's /auth/me: the clinic's review status only, no reason or note (QM-81).
function operatorProfile(status: OrganizationReviewStatus | null) {
  return {
    id: "op-1",
    name: "Desk",
    email: "desk@example.com",
    role: "OPERATOR",
    phone: null,
    organizationId: null,
    organizationName: null,
    organizationReviewStatus: status,
  };
}

function fakeFetch(respond: () => Response | Promise<Response>) {
  const paths: string[] = [];
  const authFetch = async (path: string) => {
    paths.push(path);
    return respond();
  };
  return { authFetch: createApiClient({ authFetch, publicFetch: authFetch }), paths };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const open = { isQueueOpen: true, closedForToday: false };

// QM-138: the desk reads the review status from /auth/me, so its Queue tab says what the Clinic
// tab says.
describe("the review status from /auth/me words the desk's queue line", () => {
  it.each([
    ["PENDING", "Open. Visitors can join once your clinic is approved.", "Reopened. Visitors can join once your clinic is approved."],
    ["REJECTED", "Open, but visitors can't see your clinic, so they can't join.", "Reopened, but visitors can't see your clinic, so they can't join."],
    ["SUSPENDED", "Open, but visitors can't see your clinic, so they can't join.", "Reopened, but visitors can't see your clinic, so they can't join."],
    ["APPROVED", "Open. Visitors can join the queue.", "Reopened. Visitors can join again."],
    [null, "Open. Visitors can join the queue.", "Reopened. Visitors can join again."],
  ] as const)("reads %s from /auth/me and words the desk's status and Reopen for it", async (status, line, reopened) => {
    const { authFetch, paths } = fakeFetch(() => json({ user: operatorProfile(status) }));
    const profile = await loadClinicProfile(authFetch);
    expect(paths).toEqual(["/auth/me"]);
    expect(profile?.organizationReviewStatus).toBe(status);
    expect(queueDayStatus(open, profile?.organizationReviewStatus).text).toBe(line);
    expect(reopenedMessage(open, profile?.organizationReviewStatus)).toBe(reopened);
  });

  it("returns null when /auth/me fails, so the desk keeps today's wording", async () => {
    expect(await loadClinicProfile(fakeFetch(() => json({ error: { code: "UNAUTHORIZED" } }, 401)).authFetch)).toBeNull();
  });

  it("returns null when offline", async () => {
    expect(
      await loadClinicProfile(
        fakeFetch(() => {
          throw new TypeError("Network request failed");
        }).authFetch,
      ),
    ).toBeNull();
  });

  it("returns null for a body that isn't a profile", async () => {
    expect(await loadClinicProfile(fakeFetch(() => json({ user: { id: 1 } })).authFetch)).toBeNull();
    expect(await loadClinicProfile(fakeFetch(() => new Response("not json", { status: 200 })).authFetch)).toBeNull();
  });
});
