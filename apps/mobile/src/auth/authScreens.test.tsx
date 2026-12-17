/**
 * Screen tests for sign-in and sign-up (QM-192), rendered with React Native Testing Library against
 * the fake API (src/test/fakeApi.ts): no request leaves the test. The screens submit through
 * `useFormSubmission`; these pin what a person sees and hears, so moving that sequence into the
 * hook changed none of it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";
import { LoginRequestSchema, PASSWORD_TOO_SHORT_MESSAGE, RegisterRequestSchema, type AuthResponse } from "@qm/shared";
import { apiError, createFakeApi, deferred, json, offline, type FakeApi } from "../test/fakeApi";
import LoginScreen from "../../app/login";
import RegisterScreen from "../../app/register";

const BASE_URL = "https://api.test/api/v1";

const env = vi.hoisted(() => {
  const state = {
    api: null as unknown as { fetch: (path: string, init?: object) => Promise<Response> },
    signIn: async (_session: unknown) => undefined,
    router: { canDismiss: () => false, dismissAll: () => undefined, replace: (_href: string) => undefined, push: (_href: string) => undefined },
  };
  return { state, fetch: (path: string, init?: object) => state.api.fetch(path, init) };
});
vi.mock("./AuthContext", () => ({
  API_BASE_URL: "https://api.test/api/v1",
  useAuth: () => ({ signIn: env.state.signIn, authFetch: env.fetch }),
}));
vi.mock("../api/client", () => ({ apiFetch: env.fetch }));
vi.mock("expo-router", async () => {
  const { Text } = await import("react-native");
  const { createElement } = await import("react");
  return {
    useRouter: () => env.state.router,
    useLocalSearchParams: () => ({}),
    // Link asChild renders its child (a TextLink's FocusPressable, QM-206); a plain Link renders a link Text.
    Link: ({ children, asChild }: { children?: import("react").ReactNode; asChild?: boolean }) =>
      asChild ? children : createElement(Text, { accessibilityRole: "link" }, children),
  };
});
vi.mock("expo-router/react-navigation", async () => ({ HeaderHeightContext: (await import("react")).createContext(0) }));

const SESSION: AuthResponse = {
  user: { id: "user-1", email: "visitor@example.test", name: "Visitor", role: "USER" },
  tokens: { accessToken: "access-token", refreshToken: "refresh-token", expiresIn: 900 },
};

let api: FakeApi;

beforeEach(() => {
  api = createFakeApi(BASE_URL);
  env.state.api = api;
  env.state.signIn = vi.fn(async () => undefined);
  env.state.router = { canDismiss: () => false, dismissAll: vi.fn(), replace: vi.fn(), push: vi.fn() };
});

afterEach(() => {
  expect(api.unrouted).toEqual([]);
  expect(api.contractErrors).toEqual([]);
  vi.restoreAllMocks();
});

const button = (name: string) => screen.getByRole("button", { name });
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const alerts = () => screen.queryAllByRole("alert").map((node) => node.props.children as string);

describe("sign-in screen", () => {
  it("shows app copy under each empty field, announces the first, and sends nothing", async () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    await render(<LoginScreen />);
    await fireEvent.press(button("Sign in"));
    expect(alerts()).toEqual(["Enter the email you signed up with.", "Enter your password."]);
    expect(announce).toHaveBeenLastCalledWith("Enter the email you signed up with.");
    expect(api.calls).toEqual([]);
  });

  it("clears a field's error when the person edits it, keeping the others", async () => {
    await render(<LoginScreen />);
    await fireEvent.press(button("Sign in"));
    await type("Email", "visitor@example.test");
    expect(alerts()).toEqual(["Enter your password."]);
  });

  it("signs in once, however often it is pressed, then goes home", async () => {
    const answer = deferred();
    api.on("POST", "/auth/login", answer.reply);
    await render(<LoginScreen />);
    await type("Email", " Visitor@Example.test ");
    await type("Password", "secret-password");
    // fireEvent waits for the handler's promise, so this press is awaited once the answer is in.
    const pressed = fireEvent.press(button("Sign in"));
    expect(await screen.findByText("Signing in...")).toBeTruthy();
    // Enter on the password field bypasses the disabled button; it sends nothing either.
    await fireEvent(screen.getByLabelText("Password"), "submitEditing");
    expect(api.callsTo("POST", "/auth/login")).toHaveLength(1);
    // The shared schema's parsed body: trimmed and lower-cased.
    expect(LoginRequestSchema.parse(api.call("POST", "/auth/login").body)).toEqual({
      email: "visitor@example.test",
      password: "secret-password",
    });

    answer.resolve(json(SESSION));
    await act(() => pressed);
    expect(button("Sign in")).toBeTruthy();
    expect(env.state.signIn).toHaveBeenCalledWith(SESSION);
    expect(env.state.router.replace).toHaveBeenCalledWith("/");
  });

  it("maps each refusal to its message above the button, announced again on every tap", async () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    api.on(
      "POST",
      "/auth/login",
      apiError(401, "INVALID_CREDENTIALS", "Invalid email or password."),
      apiError(401, "INVALID_CREDENTIALS", "Invalid email or password."),
      apiError(429, "RATE_LIMITED", "Slow down."),
      apiError(500, "INTERNAL", "Oops."),
      offline,
    );
    await render(<LoginScreen />);
    await type("Email", "visitor@example.test");
    await type("Password", "wrong-password");
    const expected = [
      "That email and password don't match. Check them and try again.",
      "That email and password don't match. Check them and try again.",
      "Too many attempts. Wait a few minutes, then try again.",
      "Couldn't sign in because of a problem on our side. Try again in a minute.",
      "No connection. Check your internet and try again.",
    ];
    for (const [n, message] of expected.entries()) {
      await fireEvent.press(button("Sign in"));
      expect(await screen.findByText(message)).toBeTruthy();
      expect(announce).toHaveBeenCalledTimes(n + 1);
      expect(announce).toHaveBeenLastCalledWith(message);
    }
    expect(env.state.signIn).not.toHaveBeenCalled();
  });

  it("shows 'check your email' for a sign-up still waiting for its link", async () => {
    api.on("POST", "/auth/login", apiError(403, "EMAIL_NOT_VERIFIED", "Confirm your email first."));
    await render(<LoginScreen />);
    await type("Email", "visitor@example.test");
    await type("Password", "secret-password");
    await fireEvent.press(button("Sign in"));
    expect(await screen.findByText("Check your email")).toBeTruthy();
    expect(screen.getByText(/Confirm your email address before you sign in\. We sent a link to visitor@example\.test/)).toBeTruthy();
    expect(alerts()).toEqual([]);
  });
});

describe("sign-up screen", () => {
  it("shows app copy for each refused field, and sends nothing", async () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    await render(<RegisterScreen />);
    await type("Email", "not-an-email");
    await type("Phone number", "12");
    await type("Password", "short");
    await fireEvent.press(button("Create account"));
    expect(alerts()).toEqual([
      "Enter your full name (at least 2 characters).",
      "Enter a valid email address, like name@example.com.",
      expect.any(String),
      PASSWORD_TOO_SHORT_MESSAGE,
    ]);
    expect(announce).toHaveBeenLastCalledWith("Enter your full name (at least 2 characters).");
    expect(api.calls).toEqual([]);

    await type("Full name", "Asha Rao");
    expect(alerts()).toHaveLength(3);
  });

  it("asks a clinic for its name", async () => {
    await render(<RegisterScreen />);
    await fireEvent.press(screen.getByRole("radio", { name: "I run a clinic or counter" }));
    await type("Full name", "Asha Rao");
    await type("Email", "asha@example.test");
    await type("Password", "a-long-unusual-passphrase");
    await fireEvent.press(button("Create account"));
    expect(alerts()).toEqual(["Enter your clinic or organization name."]);
  });

  it("sends the schema's body once, then shows 'check your email'", async () => {
    const answer = deferred();
    api.on("POST", "/auth/register", answer.reply);
    await render(<RegisterScreen />);
    await type("Full name", "Asha Rao");
    await type("Email", "asha@example.test");
    await type("Phone number", "98765 43210");
    await type("Password", "a-long-unusual-passphrase");
    const pressed = fireEvent.press(button("Create account"));
    expect(await screen.findByText("Creating account...")).toBeTruthy();
    await fireEvent(screen.getByLabelText("Password"), "submitEditing");
    expect(api.callsTo("POST", "/auth/register")).toHaveLength(1);
    // The shared schema's parsed body; a visitor's phone is sent, a clinic's organization isn't.
    const body = api.call("POST", "/auth/register").body as Record<string, unknown>;
    expect(RegisterRequestSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({ name: "Asha Rao", email: "asha@example.test", password: "a-long-unusual-passphrase", role: "USER" });
    expect(body.phone).toEqual(expect.any(String));
    expect(body).not.toHaveProperty("organizationName");

    answer.resolve(json({ message: "Check your email." }, 202));
    await act(() => pressed);
    expect(screen.getByText("Check your email")).toBeTruthy();
    expect(screen.getByText(/We've sent a link to asha@example\.test/)).toBeTruthy();
  });

  it("maps each refusal to its message above the button", async () => {
    api.on(
      "POST",
      "/auth/register",
      apiError(409, "EMAIL_EXISTS", "Email exists."),
      apiError(400, "VALIDATION_ERROR", "Bad input."),
      apiError(429, "RATE_LIMITED", "Slow down."),
      apiError(503, "UNAVAILABLE", "Down."),
      offline,
    );
    await render(<RegisterScreen />);
    await type("Full name", "Asha Rao");
    await type("Email", "asha@example.test");
    await type("Phone number", "98765 43210");
    await type("Password", "a-long-unusual-passphrase");
    for (const message of [
      "An account with this email already exists. Sign in, or reset your password if you've forgotten it.",
      "Some details weren't accepted. Check the form and try again.",
      "Too many sign-up attempts from this network. If you already have an account, sign in or reset your password. Otherwise, try again later.",
      "Couldn't create the account because of a problem on our side. Try again in a minute.",
      "No connection. Check your internet and try again.",
    ]) {
      await fireEvent.press(button("Create account"));
      expect(await screen.findByText(message)).toBeTruthy();
      expect(alerts()).toEqual([message]);
    }
  });
});
