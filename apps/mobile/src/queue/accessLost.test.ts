import { describe, expect, it } from "vitest";
import {
  accessLostBannerVisible,
  accessLostCheck,
  accessLostMessage,
  accessLostOutcome,
  askAccessLost,
  isRevocation,
  nextSelectedLocationId,
  readErrorCode,
} from "./accessLost";

describe("isRevocation", () => {
  it("is a 403 whose error code is FORBIDDEN", () => {
    expect(isRevocation(403, "FORBIDDEN")).toBe(true);
  });

  // QM-130: the API answers a location the user may no longer manage like an unknown one.
  it("is a 404 whose error code is LOCATION_NOT_FOUND", () => {
    expect(isRevocation(404, "LOCATION_NOT_FOUND")).toBe(true);
    expect(isRevocation(404, null)).toBe(false);
    expect(isRevocation(404, "ENTRY_NOT_FOUND")).toBe(false);
    expect(isRevocation(403, "LOCATION_NOT_FOUND")).toBe(false);
  });

  it("is not any other 403: a proxy or firewall page says nothing about the assignment", () => {
    expect(isRevocation(403, null)).toBe(false);
    expect(isRevocation(403, "RATE_LIMITED")).toBe(false);
  });

  it("is not another status that happens to carry the code", () => {
    expect(isRevocation(401, "FORBIDDEN")).toBe(false);
    expect(isRevocation(500, "FORBIDDEN")).toBe(false);
  });
});

// QM-130: a visitor's screen has no check, so its sync must get none, or a 404 would be retried
// as an outage ("Reconnecting") instead of left as nothing to listen to.
describe("accessLostCheck", () => {
  it("gives the sync no check when the screen has none", () => {
    expect(accessLostCheck(false, () => undefined)).toBeUndefined();
  });

  it("asks the screen's latest check, and retries when it has gone", async () => {
    let screen: (() => "stop" | "retry") | undefined = () => "stop";
    const check = accessLostCheck(true, () => screen);
    expect(await check?.()).toBe("stop");
    screen = undefined;
    expect(await check?.()).toBe("retry");
  });
});

describe("accessLostOutcome", () => {
  it("stops syncing when the reloaded locations no longer include the lost one", () => {
    expect(accessLostOutcome("loc_1", ["loc_2"])).toBe("stop");
    expect(accessLostOutcome("loc_1", [])).toBe("stop");
  });

  it("keeps syncing when the location is still assigned (re-invited, or a wrong signal)", () => {
    expect(accessLostOutcome("loc_1", ["loc_1", "loc_2"])).toBe("retry");
  });

  it("keeps syncing when the locations could not be reloaded: nothing confirmed the loss", () => {
    expect(accessLostOutcome("loc_1", null)).toBe("retry");
  });
});

describe("nextSelectedLocationId", () => {
  it("keeps the selection while it is still assigned", () => {
    expect(nextSelectedLocationId("loc_2", ["loc_1", "loc_2"])).toBe("loc_2");
  });

  it("moves to the first location when the selection is gone, or to none", () => {
    expect(nextSelectedLocationId("loc_1", ["loc_2", "loc_3"])).toBe("loc_2");
    expect(nextSelectedLocationId("loc_1", [])).toBeNull();
    expect(nextSelectedLocationId(null, ["loc_2"])).toBe("loc_2");
  });
});

describe("accessLostBannerVisible", () => {
  const banner = { lostId: "loc_1", shownFor: "loc_2" };

  it("shows on the location the desk moved to", () => {
    expect(accessLostBannerVisible(banner, "loc_2", ["loc_2", "loc_3"])).toBe(true);
  });

  it("shows on the empty state when no location is left", () => {
    expect(accessLostBannerVisible({ lostId: "loc_1", shownFor: null }, null, [])).toBe(true);
  });

  it("goes once the operator picks another location", () => {
    expect(accessLostBannerVisible(banner, "loc_3", ["loc_2", "loc_3"])).toBe(false);
  });

  it("goes once the lost location is assigned again", () => {
    expect(accessLostBannerVisible(banner, "loc_2", ["loc_1", "loc_2"])).toBe(false);
  });

  it("is hidden when there is nothing to say", () => {
    expect(accessLostBannerVisible(null, "loc_2", ["loc_2"])).toBe(false);
  });
});

describe("accessLostMessage", () => {
  it("names the location when it is known", () => {
    expect(accessLostMessage("City Clinic")).toBe(
      "You no longer have access to City Clinic. Ask your provider if this is a mistake.",
    );
    expect(accessLostMessage(undefined)).toBe(
      "You no longer have access to this location. Ask your provider if this is a mistake.",
    );
  });
});

describe("readErrorCode", () => {
  const response = (body: string) => new Response(body, { status: 403 });

  it("reads the API's error code", async () => {
    expect(await readErrorCode(response('{"error":{"code":"FORBIDDEN","message":"No access"}}'))).toBe("FORBIDDEN");
  });

  it("is null for a body that isn't the API's: a proxy's page, an empty body, another shape", async () => {
    expect(await readErrorCode(response("<html>403 Forbidden</html>"))).toBeNull();
    expect(await readErrorCode(response(""))).toBeNull();
    expect(await readErrorCode(response('{"error":"FORBIDDEN"}'))).toBeNull();
    expect(await readErrorCode(response("null"))).toBeNull();
  });

  it("makes a proxy's 403 a failure to retry, not a revocation", async () => {
    expect(isRevocation(403, await readErrorCode(response("<html>403 Forbidden</html>")))).toBe(false);
  });
});

describe("askAccessLost", () => {
  it("passes on the screen's answer, given at once or later", async () => {
    expect(await askAccessLost(() => "stop")).toBe("stop");
    expect(await askAccessLost(async () => "stop" as const)).toBe("stop");
    expect(await askAccessLost(async () => "retry" as const)).toBe("retry");
  });

  it("retries when there is no screen to ask (the visitor's queue)", async () => {
    expect(await askAccessLost(undefined)).toBe("retry");
  });

  it("retries when the screen fails to answer", async () => {
    expect(await askAccessLost(() => Promise.reject(new Error("offline")))).toBe("retry");
    expect(
      await askAccessLost(() => {
        throw new Error("boom");
      }),
    ).toBe("retry");
  });
});
