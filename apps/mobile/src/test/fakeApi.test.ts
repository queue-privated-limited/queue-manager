import { describe, expect, it } from "vitest";
import { apiError, createFakeApi, json } from "./fakeApi";

// QM-189: a canned body that drifts from the API's contract fails the test that serves it.
describe("the fake API holds canned bodies to the contract", () => {
  it("serves a body that matches the route's schema", async () => {
    const api = createFakeApi();
    api.on("GET", "/queue/my", json({ entries: [] }));
    expect((await api.fetch("/queue/my")).status).toBe(200);
    expect(api.contractErrors).toEqual([]);
  });

  it("fails a successful body the contract doesn't allow", async () => {
    const api = createFakeApi();
    api.on("GET", "/queue/live", json({ entries: [], missed: [] }));
    await expect(api.fetch("/queue/live?locationId=loc-1")).rejects.toThrow(/GET \/queue\/live answered 200/);
    expect(api.contractErrors).toHaveLength(1);
  });

  it("fails a refusal that isn't the API's error envelope", async () => {
    const api = createFakeApi();
    api.on("POST", "/queue/join", json({ error: { code: "QUEUE_CLOSED" } }, 409));
    await expect(api.fetch("/queue/join", { method: "POST" })).rejects.toThrow(/answered 409/);
    api.on("POST", "/queue/join", apiError(409, "QUEUE_CLOSED", "Closed"));
    expect((await api.fetch("/queue/join", { method: "POST" })).status).toBe(409);
  });

  it("lets through bodies that aren't JSON and routes the app reads nothing from", async () => {
    const api = createFakeApi();
    api.on("GET", "/queue/my", new Response("<html>Bad gateway</html>", { status: 502 }));
    api.on("DELETE", "/locations/loc-1/operators/op-1", json({ anything: true }));
    expect((await api.fetch("/queue/my")).status).toBe(502);
    expect((await api.fetch("/locations/loc-1/operators/op-1", { method: "DELETE" })).status).toBe(200);
    expect(api.contractErrors).toEqual([]);
  });
});
