/**
 * Screen tests for the provider's Clinic tab (QM-235): keyboard focus on the Accepting patients switch while
 * its change is saved. Rendered against a fake API (src/test/fakeApi.ts): no request leaves the test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Platform } from "react-native";
import type { ServiceLocationDto } from "@qm/shared";
import { apiError, createFakeApi, deferred, json, type FakeApi } from "../test/fakeApi";
import { focusLog, keyboardFocus } from "../test/react-native.mjs";
import { ClinicView } from "./ClinicView";

const auth = vi.hoisted(() => {
  const state = {
    api: null as unknown as { fetch: (path: string, init?: object) => Promise<Response> },
    user: { id: "owner-1", email: "owner@example.test", role: "SERVICE_PROVIDER" },
  };
  return { state, value: { user: state.user, authFetch: (path: string, init?: object) => state.api.fetch(path, init) } };
});
vi.mock("../auth/AuthContext", () => ({ API_BASE_URL: "https://api.test/api/v1", useAuth: () => auth.value }));
vi.mock("../api/client", () => ({ apiFetch: auth.value.authFetch }));
vi.mock("expo-router/react-navigation", async () => ({ HeaderHeightContext: (await import("react")).createContext(0) }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));

const MAIN: ServiceLocationDto = {
  id: "loc-1",
  organizationId: "org-1",
  name: "Main Street Clinic",
  address: "1 Main Street",
  timezone: "Asia/Kolkata",
  isQueueOpen: true,
  closedForToday: false,
  notifyThreshold: 2,
  createdAt: "2026-12-01T00:00:00.000Z",
};
const HILL: ServiceLocationDto = { ...MAIN, id: "loc-2", name: "Hill Road Clinic" };
const SWITCH = "Accepting patients at Main Street Clinic";

let api: FakeApi;

beforeEach(() => {
  api = createFakeApi();
  auth.state.api = api;
  api.on("GET", "/auth/me", apiError(404, "NOT_FOUND", "No profile."));
  api.on("GET", "/queue/locations", json({ locations: [MAIN, HILL] }));
  api.on("GET", "/locations/loc-1/operators", json({ operators: [] }));
  api.on("GET", "/locations/loc-2/operators", json({ operators: [] }));
  focusLog.length = 0;
});

afterEach(() => {
  expect(api.unrouted).toEqual([]);
  expect(api.contractErrors).toEqual([]);
  vi.restoreAllMocks();
});

describe("the Accepting patients switch while its change is saved", () => {
  const os = Platform.OS;
  afterEach(() => {
    Platform.OS = os;
  });
  const toggle = (name = SWITCH) => screen.getByRole("switch", { name });

  async function pressed(platform: typeof Platform.OS, { keyed }: { keyed: boolean }) {
    Platform.OS = platform;
    const answer = deferred();
    api.on("PATCH", "/locations/loc-1", answer.reply);
    await render(<ClinicView />);
    await screen.findByRole("switch", { name: SWITCH });
    if (keyed) await fireEvent(toggle(), "focus");
    if (platform === "android") await fireEvent.press(toggle());
    else await fireEvent(toggle(), "valueChange", false);
    return (res: Response) => act(async () => answer.resolve(res));
  }

  it.each([
    ["is saved", () => json({ location: { ...MAIN, isQueueOpen: false } }), "Main Street Clinic is no longer accepting new patients.", false],
    ["is refused", () => apiError(500, "INTERNAL", "Broken."), "Broken.", true],
  ])("keeps keyboard focus on Android when it %s", async (_case, response, message, checked) => {
    const answer = await pressed("android", { keyed: true });
    expect(keyboardFocus()).toBe(SWITCH);
    expect(toggle().props.accessibilityState).toEqual({ checked: true, disabled: false, busy: true });
    // One change at a time, whichever switch is pressed.
    await fireEvent.press(toggle());
    await fireEvent.press(toggle("Accepting patients at Hill Road Clinic"));
    expect(api.calls.filter((c) => c.method === "PATCH")).toHaveLength(1);

    await answer(response());
    expect(await screen.findByText(message)).toBeTruthy();
    await waitFor(() => expect(toggle().props.accessibilityState).toEqual({ checked, disabled: false, busy: false }));
    expect(keyboardFocus()).toBe(SWITCH);
  });

  it("moves no focus after a tap on Android", async () => {
    const answer = await pressed("android", { keyed: false });
    await answer(json({ location: { ...MAIN, isQueueOpen: false } }));
    await screen.findByText("Main Street Clinic is no longer accepting new patients.");
    expect(focusLog).toEqual([]);
  });

  it.each(["web", "ios"] as const)("is disabled while it is saved on %s, as before", async (platform) => {
    const answer = await pressed(platform, { keyed: true });
    expect(toggle().props.disabled).toBe(true);
    await answer(json({ location: { ...MAIN, isQueueOpen: false } }));
    await waitFor(() => expect(toggle().props.disabled).toBe(false));
  });
});
