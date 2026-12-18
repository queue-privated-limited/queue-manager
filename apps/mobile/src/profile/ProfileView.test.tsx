/**
 * Screen tests for Profile's phone (QM-214): with phone verification available, changing the phone
 * runs the verify flow (enter the number, then the 6-digit code), and without it the phone is saved
 * as before. Rendered against a fake API (src/test/fakeApi.ts): no request leaves the test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { apiError, createFakeApi, json, offline, type FakeApi } from "../test/fakeApi";
import { ProfileView } from "./ProfileView";

const BASE_URL = "https://api.test/api/v1";

const auth = vi.hoisted(() => {
  const state = {
    api: null as unknown as { fetch: (path: string, init?: object) => Promise<Response> },
    user: { id: "user-1", email: "visitor@example.test", role: "USER" },
  };
  const fetch = (path: string, init?: object) => state.api.fetch(path, init);
  return { state, fetch, value: { user: state.user, authFetch: fetch, signOut: async () => undefined } };
});
vi.mock("../auth/AuthContext", () => ({ API_BASE_URL: "https://api.test/api/v1", useAuth: () => auth.value }));
vi.mock("../api/client", () => ({ apiFetch: auth.fetch }));
vi.mock("expo-router", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("expo-router/react-navigation", async () => ({ HeaderHeightContext: (await import("react")).createContext(0) }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));

const user = (overrides: Record<string, unknown> = {}) => ({
  id: "user-1",
  name: "Visitor",
  email: "visitor@example.test",
  role: "USER",
  phone: "+919876543210",
  phoneVerified: false,
  organizationId: null,
  organizationName: null,
  ...overrides,
});
const profile = (alerts: { sms: boolean; phoneVerification?: boolean }, overrides: Record<string, unknown> = {}) =>
  json({ user: user(overrides), alerts });

let api: FakeApi;

beforeEach(() => {
  api = createFakeApi(BASE_URL);
  auth.state.api = api;
});

afterEach(() => {
  expect(api.unrouted).toEqual([]);
  expect(api.contractErrors).toEqual([]);
  vi.restoreAllMocks();
});

const button = (name: string) => screen.getByRole("button", { name });

describe("Profile phone verification (QM-214)", () => {
  it("verifies a new phone: enter the number, then the code", async () => {
    api.on("GET", "/auth/me", profile({ sms: true, phoneVerification: true }));
    api.on("POST", "/auth/phone/verify/start", json({ status: "CODE_SENT_IF_ALLOWED" }, 202));
    api.on("POST", "/auth/phone/verify/check", json({ user: user({ phone: "+919812345678", phoneVerified: true }) }));
    await render(<ProfileView />);

    expect(await screen.findByText("Not verified yet. Verify it to get text alerts.")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Phone number"), "98123 45678");
    await fireEvent.press(button("Send code"));
    expect(api.call("POST", "/auth/phone/verify/start").body).toEqual({ phone: "+919812345678" });

    expect(await screen.findByText(/If a code doesn't arrive in a minute, check the number and try again\./)).toBeTruthy();
    // The resend button waits out the cooldown.
    expect(screen.getByRole("button", { name: "Resend code in 60 s" }).props.accessibilityState?.disabled).toBe(true);

    await fireEvent.changeText(screen.getByLabelText("6-digit code"), "123456");
    await fireEvent.press(button("Verify"));
    expect(api.call("POST", "/auth/phone/verify/check").body).toEqual({ code: "123456" });
    expect(await screen.findByText("Phone number verified.")).toBeTruthy();
    expect(screen.getByText("Verified. Text alerts go to this number.")).toBeTruthy();
    // The phone changes only through start and check: never PATCH.
    expect(api.callsTo("PATCH", "/auth/me")).toEqual([]);
  });

  it("refuses a number that isn't an Indian mobile before sending anything", async () => {
    api.on("GET", "/auth/me", profile({ sms: true, phoneVerification: true }));
    await render(<ProfileView />);
    await fireEvent.changeText(await screen.findByLabelText("Phone number"), "+14155551234");
    await fireEvent.press(button("Send code"));
    expect(await screen.findByText("Enter an Indian mobile number.")).toBeTruthy();
    expect(api.callsTo("POST", "/auth/phone/verify/start")).toEqual([]);
  });

  it("says when to try again after too many codes, and when verification is unavailable", async () => {
    api.on("GET", "/auth/me", profile({ sms: true, phoneVerification: true }));
    api.on(
      "POST",
      "/auth/phone/verify/start",
      apiError(429, "RATE_LIMITED", "Wait.", { retryAfterSeconds: 40 }),
      apiError(503, "PHONE_VERIFICATION_UNAVAILABLE", "Unavailable."),
      offline,
    );
    await render(<ProfileView />);
    await fireEvent.press(await screen.findByRole("button", { name: "Send code" }));
    expect(await screen.findByText("You've asked for a code recently. Try again in 40 seconds.")).toBeTruthy();
    await fireEvent.press(button("Send code"));
    expect(await screen.findByText("Phone verification isn't available right now. Try again later.")).toBeTruthy();
    await fireEvent.press(button("Send code"));
    expect(await screen.findByText("No connection. Check your internet and try again.")).toBeTruthy();
  });

  it("explains a wrong or expired code, and goes back to change the number", async () => {
    api.on("GET", "/auth/me", profile({ sms: true, phoneVerification: true }));
    api.on("POST", "/auth/phone/verify/start", json({ status: "CODE_SENT_IF_ALLOWED" }, 202));
    api.on(
      "POST",
      "/auth/phone/verify/check",
      apiError(400, "PHONE_CODE_INCORRECT", "Wrong."),
      apiError(400, "PHONE_CODE_EXPIRED", "Expired."),
    );
    await render(<ProfileView />);
    await fireEvent.press(await screen.findByRole("button", { name: "Send code" }));
    await fireEvent.changeText(await screen.findByLabelText("6-digit code"), "111111");
    await fireEvent.press(button("Verify"));
    expect(await screen.findByText("That code isn't right. Check it and try again.")).toBeTruthy();
    await fireEvent.press(button("Verify"));
    expect(await screen.findByText("That code has expired or can't be used any more. Ask for a new code.")).toBeTruthy();

    // Back on the number inside the cooldown, a new code waits too.
    await fireEvent.press(button("Change number"));
    const send = await screen.findByRole("button", { name: /^Send code in \d+ s$/ });
    expect(send.props.accessibilityState?.disabled).toBe(true);
  });

  it("asks for six digits before checking", async () => {
    api.on("GET", "/auth/me", profile({ sms: true, phoneVerification: true }));
    api.on("POST", "/auth/phone/verify/start", json({ status: "CODE_SENT_IF_ALLOWED" }, 202));
    await render(<ProfileView />);
    await fireEvent.press(await screen.findByRole("button", { name: "Send code" }));
    await fireEvent.changeText(await screen.findByLabelText("6-digit code"), "12");
    await fireEvent.press(button("Verify"));
    expect(await screen.findByText("Enter the 6-digit code from the text message.")).toBeTruthy();
    expect(api.callsTo("POST", "/auth/phone/verify/check")).toEqual([]);
  });

  it("saves the phone as before while verification isn't available", async () => {
    api.on("GET", "/auth/me", profile({ sms: false, phoneVerification: false }));
    api.on("PATCH", "/auth/me", json({ user: user({ phone: "+919812345678" }) }));
    await render(<ProfileView />);
    await fireEvent.changeText(await screen.findByLabelText("Phone number"), "+919812345678");
    await fireEvent.press(button("Save phone"));
    expect(await screen.findByText("Phone number saved.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send code" })).toBeNull();
  });

  it("saves the phone as before for staff, who get no alerts on their own accounts", async () => {
    auth.value.user = { ...auth.state.user, role: "OPERATOR" };
    api.on("GET", "/auth/me", profile({ sms: true, phoneVerification: true }, { role: "OPERATOR" }));
    await render(<ProfileView />);
    expect(await screen.findByRole("button", { name: "Save phone" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send code" })).toBeNull();
    auth.value.user = auth.state.user;
  });
});
