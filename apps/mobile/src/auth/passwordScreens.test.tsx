/**
 * Screen tests for the forgotten-password, set-password and email-confirmation screens (QM-192),
 * rendered with React Native Testing Library against the fake API (src/test/fakeApi.ts). They
 * submit through `useFormSubmission`; these pin what a person sees for each answer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { PASSWORD_TOO_SHORT_MESSAGE } from "@qm/shared";
import { apiError, createFakeApi, json, offline, type FakeApi } from "../test/fakeApi";
import ForgotPasswordScreen from "../../app/forgot-password";
import ResetPasswordScreen from "../../app/reset-password";
import VerifyEmailScreen from "../../app/verify-email";

const BASE_URL = "https://api.test/api/v1";
const TOKEN = "a-one-time-token-from-the-email";

const env = vi.hoisted(() => {
  const state = {
    api: null as unknown as { fetch: (path: string, init?: object) => Promise<Response> },
    params: {} as Record<string, string>,
    router: { replace: (_href: string) => undefined },
  };
  return { state, fetch: (path: string, init?: object) => state.api.fetch(path, init) };
});
vi.mock("./AuthContext", () => ({ API_BASE_URL: "https://api.test/api/v1", useAuth: () => ({ authFetch: env.fetch }) }));
vi.mock("../api/client", () => ({ apiFetch: env.fetch }));
vi.mock("expo-router", async () => {
  const { Text } = await import("react-native");
  const { createElement } = await import("react");
  return {
    useRouter: () => env.state.router,
    useLocalSearchParams: () => env.state.params,
    // Link asChild renders its child (a TextLink's FocusPressable, QM-206); a plain Link renders a link Text.
    Link: ({ children, asChild }: { children?: import("react").ReactNode; asChild?: boolean }) =>
      asChild ? children : createElement(Text, { accessibilityRole: "link" }, children),
  };
});
vi.mock("expo-router/react-navigation", async () => ({ HeaderHeightContext: (await import("react")).createContext(0) }));

let api: FakeApi;

beforeEach(() => {
  api = createFakeApi(BASE_URL);
  env.state.api = api;
  env.state.params = {};
  env.state.router = { replace: vi.fn() };
});

afterEach(() => {
  expect(api.unrouted).toEqual([]);
  expect(api.contractErrors).toEqual([]);
});

const button = (name: string) => screen.getByRole("button", { name });
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const alerts = () => screen.queryAllByRole("alert").map((node) => node.props.children as string);

describe("forgot-password screen", () => {
  it("asks for an email before sending, then says what each answer means", async () => {
    api.on("POST", "/auth/forgot-password", json({ message: "Sent." }), apiError(429, "RATE_LIMITED", "Slow down."), offline);
    await render(<ForgotPasswordScreen />);
    await fireEvent.press(button("Send reset link"));
    expect(alerts()).toEqual(["Enter the email you signed up with."]);
    expect(api.calls).toEqual([]);

    await type("Email", "visitor@example.test");
    expect(alerts()).toEqual([]);
    await fireEvent.press(button("Send reset link"));
    expect(screen.getByText("If an account exists for that email, we've sent a reset link. Check your inbox.")).toBeTruthy();
    expect(api.call("POST", "/auth/forgot-password").body).toEqual({ email: "visitor@example.test" });

    await fireEvent.press(button("Send reset link"));
    expect(alerts()).toEqual(["Too many requests. Wait a minute, then try again."]);
    await fireEvent.press(button("Send reset link"));
    expect(alerts()).toEqual(["No connection. Check your internet and try again."]);
  });
});

describe("set-password screen", () => {
  it("checks the new password on the device, then saves it", async () => {
    env.state.params = { token: TOKEN };
    api.on("POST", "/auth/reset-password", json({ message: "Password updated." }));
    await render(<ResetPasswordScreen />);
    await type("New password", "short");
    await fireEvent.press(button("Save new password"));
    expect(alerts()).toEqual([PASSWORD_TOO_SHORT_MESSAGE]);

    await type("New password", "a-long-unusual-passphrase");
    await type("Confirm new password", "something-else-entirely");
    await fireEvent.press(button("Save new password"));
    expect(alerts()).toEqual(["The passwords don't match."]);
    expect(api.calls).toEqual([]);

    await type("Confirm new password", "a-long-unusual-passphrase");
    await fireEvent.press(button("Save new password"));
    expect(api.call("POST", "/auth/reset-password").body).toEqual({ token: TOKEN, newPassword: "a-long-unusual-passphrase" });
    expect(screen.getByText(/Your password has been changed\./)).toBeTruthy();
  });

  it("offers a new link only when the link itself is the problem", async () => {
    env.state.params = { token: TOKEN };
    api.on("POST", "/auth/reset-password", apiError(400, "INVALID_RESET_TOKEN", "Bad token."), apiError(500, "INTERNAL", "Oops."));
    await render(<ResetPasswordScreen />);
    await type("New password", "a-long-unusual-passphrase");
    await type("Confirm new password", "a-long-unusual-passphrase");
    await fireEvent.press(button("Save new password"));
    expect(alerts()).toEqual(["This link has expired or was already used. Request a new one."]);
    expect(screen.getByRole("link", { name: "Request a new link" })).toBeTruthy();

    await fireEvent.press(button("Save new password"));
    expect(alerts()).toEqual(["Couldn't reset your password. Try again in a moment."]);
    expect(screen.queryByRole("link", { name: "Request a new link" })).toBeNull();
  });

  it("refuses an incomplete link without sending it", async () => {
    env.state.params = { token: "short", invite: "1" };
    await render(<ResetPasswordScreen />);
    await type("Password", "a-long-unusual-passphrase");
    await type("Confirm password", "a-long-unusual-passphrase");
    await fireEvent.press(button("Save password"));
    expect(alerts()).toEqual(["This reset link is incomplete. Request a new one."]);
    expect(screen.getByRole("link", { name: "Email me a link" })).toBeTruthy();
    expect(api.calls).toEqual([]);
  });
});

describe("email-confirmation screen", () => {
  it("asks for the password, and announces the same refusal again on another tap", async () => {
    env.state.params = { token: TOKEN };
    api.on(
      "POST",
      "/auth/verify-email",
      apiError(401, "VERIFICATION_PASSWORD_MISMATCH", "Wrong password."),
      apiError(401, "VERIFICATION_PASSWORD_MISMATCH", "Wrong password."),
      offline,
      json({ message: "Confirmed." }),
    );
    await render(<VerifyEmailScreen />);
    await fireEvent.press(button("Confirm my email"));
    expect(alerts()).toEqual(["Enter the password you chose when you signed up."]);
    expect(api.calls).toEqual([]);

    await type("Password", "wrong-password");
    await fireEvent.press(button("Confirm my email"));
    const mismatch = "That isn't the password you chose when you signed up. Check it and try again.";
    const first = screen.getByRole("alert");
    expect(first.props.children).toBe(mismatch);
    expect(api.call("POST", "/auth/verify-email").body).toEqual({ token: TOKEN, password: "wrong-password" });

    // A new element for the same text, so screen readers announce it again.
    await fireEvent.press(button("Confirm my email"));
    expect(alerts()).toEqual([mismatch]);
    expect(screen.getByRole("alert")).not.toBe(first);

    await fireEvent.press(button("Confirm my email"));
    expect(alerts()).toEqual(["No connection. Check your internet and try again."]);

    await fireEvent.press(button("Confirm my email"));
    expect(screen.getByRole("header", { name: "Email confirmed" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm my email" })).toBeNull();
    await fireEvent.press(button("Sign in"));
    expect(env.state.router.replace).toHaveBeenCalledWith("/login");
  });
});
