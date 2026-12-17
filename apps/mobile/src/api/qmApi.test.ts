import { describe, expect, it } from "vitest";
import type { QueueEntryDto, ServiceLocationDto } from "@qm/shared";
import { ContractError, createApiClient, readRefusal, refusalMessage, responseSchemaFor } from "./qmApi";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const LOCATION: ServiceLocationDto = {
  id: "loc-1",
  organizationId: "org-1",
  name: "Main Street Clinic",
  address: null,
  timezone: "Asia/Kolkata",
  isQueueOpen: true,
  closedForToday: false,
  notifyThreshold: 2,
  createdAt: "2026-12-01T00:00:00.000Z",
};

const ENTRY: QueueEntryDto = {
  id: "e1",
  locationId: "loc-1",
  locationName: "Main Street Clinic",
  patientName: "Asha",
  tokenNumber: 1,
  queueDate: "2026-12-18",
  entryType: "ONLINE",
  status: "WAITING",
  positionAhead: 0,
  createdAt: "2026-12-18T04:00:00.000Z",
};

/** A client whose fetches record each request and answer with `reply`. */
function client(reply: () => Response | Promise<Response>) {
  const calls: { via: "auth" | "public"; path: string; init?: RequestInit }[] = [];
  const fetchVia = (via: "auth" | "public") => async (path: string, init?: RequestInit) => {
    calls.push({ via, path, init });
    return reply();
  };
  return { api: createApiClient({ authFetch: fetchVia("auth"), publicFetch: fetchVia("public") }), calls };
}

describe("readRefusal", () => {
  it("reads the API's code, message and details", async () => {
    const res = json({ error: { code: "DUPLICATE_PHONE", message: "Already queued", details: { tokenNumber: 4 } } }, 409);
    expect(await readRefusal(res)).toEqual({
      ok: false,
      status: 409,
      code: "DUPLICATE_PHONE",
      message: "Already queued",
      details: { tokenNumber: 4 },
    });
  });

  it("leaves details out when the API sent none", async () => {
    expect(await readRefusal(json({ error: { code: "QUEUE_CLOSED", message: "Closed" } }, 409))).not.toHaveProperty("details");
  });

  it("gives code null and no message for a body that isn't the API's", async () => {
    const none = { ok: false, status: 502, code: null, message: "" };
    expect(await readRefusal(new Response("<html>Bad gateway</html>", { status: 502 }))).toEqual(none);
    expect(await readRefusal(new Response("", { status: 502 }))).toEqual(none);
    expect(await readRefusal(json(null, 502))).toEqual(none);
    expect(await readRefusal(json({ error: "FORBIDDEN" }, 502))).toEqual(none);
  });

  it("drops a code or message that isn't a string", async () => {
    expect(await readRefusal(json({ error: { code: 7, message: { text: "x" } } }, 400))).toEqual({
      ok: false,
      status: 400,
      code: null,
      message: "",
    });
    expect(await readRefusal(json({ error: { code: "X" } }, 400))).toMatchObject({ code: "X", message: "" });
  });
});

describe("refusalMessage", () => {
  it("is the API's message, or the fallback when there is none", () => {
    expect(refusalMessage({ message: "Nope" }, "fallback")).toBe("Nope");
    expect(refusalMessage({ message: "" }, "fallback")).toBe("fallback");
  });
});

describe("createApiClient", () => {
  it("parses a successful answer with the endpoint's schema", async () => {
    const { api, calls } = client(() => json({ entries: [ENTRY], extra: "ignored" }));
    expect(await api.queue.my()).toEqual({ ok: true, status: 200, data: { entries: [ENTRY] } });
    expect(calls).toEqual([{ via: "auth", path: "/queue/my", init: undefined }]);
  });

  it("throws ContractError when a successful answer breaks the contract", async () => {
    const { api } = client(() => json({ entries: [{ ...ENTRY, tokenNumber: "one" }] }));
    await expect(api.queue.my()).rejects.toBeInstanceOf(ContractError);
    await expect(client(() => json({ entry: {} })).api.queue.callNext("loc-1")).rejects.toThrow(
      "Unexpected response from /queue/call-next",
    );
  });

  it("returns the refusal on a failed answer", async () => {
    const { api } = client(() => json({ error: { code: "FORBIDDEN", message: "No access" } }, 403));
    expect(await api.queue.live("loc-1")).toEqual({ ok: false, status: 403, code: "FORBIDDEN", message: "No access" });
  });

  it("lets a dropped connection throw, as fetch does", async () => {
    const { api } = client(() => Promise.reject(new TypeError("Network request failed")));
    await expect(api.queue.staffLocations()).rejects.toThrow("Network request failed");
  });

  it("sends each request as the screens did", async () => {
    const { api, calls } = client(() => json({ entry: ENTRY }));
    await api.queue.join({ locationId: "loc-1", smsConsent: true, idempotencyKey: "qm-key-123" });
    await api.queue.cancel("e1");
    await api.queue.setStatus("e1", { status: "COMPLETED", expectedStatus: "IN_PROGRESS" });
    expect(calls.map((c) => [c.via, c.path, c.init?.method, c.init?.body])).toEqual([
      ["auth", "/queue/join", "POST", JSON.stringify({ locationId: "loc-1", smsConsent: true, idempotencyKey: "qm-key-123" })],
      ["auth", "/queue/e1/cancel", "POST", undefined],
      ["auth", "/queue/e1/status", "PATCH", JSON.stringify({ status: "COMPLETED", expectedStatus: "IN_PROGRESS" })],
    ]);
    expect(calls[0]?.init?.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("encodes the location id in the live queue's query", async () => {
    const { api, calls } = client(() =>
      json({ location: LOCATION, queueDate: "2026-12-18", entries: [], missed: [], serverTime: "2026-12-18T05:00:00.000Z" }),
    );
    await api.queue.live("a b&c");
    expect(calls[0]?.path).toBe("/queue/live?locationId=a%20b%26c");
  });

  it("creates a location without an id and updates one with it", async () => {
    const { api, calls } = client(() => json({ location: LOCATION }));
    await api.locations.save(undefined, { name: "Main Street Clinic" });
    await api.locations.save("loc-1", { isQueueOpen: false });
    expect(calls.map((c) => [c.path, c.init?.method])).toEqual([
      ["/locations", "POST"],
      ["/locations/loc-1", "PATCH"],
    ]);
  });

  it("reads nothing from answers that carry nothing, and still returns their refusal", async () => {
    expect(await client(() => json({ removed: true })).api.operators.remove("loc-1", "op-1")).toEqual({
      ok: true,
      status: 200,
      data: null,
    });
    expect(await client(() => json({ error: { code: "INVALID_PASSWORD", message: "Wrong" } }, 401)).api.me.delete({ password: "x" })).toMatchObject({
      ok: false,
      code: "INVALID_PASSWORD",
    });
  });

  it("sends the public endpoints without the session", async () => {
    const { api, calls } = client(() => json({ locations: [LOCATION], hasMore: false, nextCursor: null }));
    const page = await api.locations.list("/locations?openOnly=true");
    expect(page).toEqual({ ok: true, status: 200, data: { locations: [LOCATION], hasMore: false, nextCursor: null } });
    expect(calls[0]).toMatchObject({ via: "public", path: "/locations?openOnly=true" });
    await api.auth.resetPassword({ token: "t", newPassword: "long enough" });
    expect(calls[1]).toMatchObject({ via: "public", path: "/auth/reset-password" });
  });
});

describe("responseSchemaFor", () => {
  it("finds the schema by method and path, ids included", () => {
    expect(responseSchemaFor("GET", "/queue/live")).toBeDefined();
    expect(responseSchemaFor("POST", "/queue/abc123/cancel")).toBe(responseSchemaFor("POST", "/queue/join"));
    expect(responseSchemaFor("PATCH", "/locations/loc-1")).toBeDefined();
  });

  it("has none where the app reads no body", () => {
    expect(responseSchemaFor("DELETE", "/locations/loc-1/operators/op-1")).toBeUndefined();
    expect(responseSchemaFor("GET", "/queue/stream")).toBeUndefined();
  });
});
