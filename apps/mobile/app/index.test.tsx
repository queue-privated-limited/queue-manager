/**
 * Screen tests for the home screen's tabs (QM-202), rendered with React Native Testing Library
 * under the real AuthProvider, whose session talks to the fake API (src/test/fakeApi.ts): no
 * request leaves the test. Each tab's view is a stand-in, since what's pinned here is which tab a
 * sign-in opens on, not what the views load.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { AuthResponse, Role } from "@qm/shared";
import { createFakeApi, type FakeApi } from "../src/test/fakeApi";
import { API_BASE_URL, AuthProvider, useAuth } from "../src/auth/AuthContext";
import HomeScreen from "./index";

// The welcome screen require()s its icon, which Metro turns into an asset id; Node would read the
// PNG as JavaScript. Any number stands in for the asset id. (The mobile tsconfig has no Node
// types, so the bit of require used here is declared.)
declare const require: { extensions: Record<string, (module: { exports: unknown }) => void> };
require.extensions[".png"] = (module) => {
  module.exports = 1;
};

const net = vi.hoisted(() => ({
  api: null as unknown as { fetch: (path: string, init?: object) => Promise<Response> },
}));
vi.mock("../src/api/client", () => ({ apiFetch: (path: string, init?: object) => net.api.fetch(path, init) }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
vi.mock("expo-router", async () => {
  const { Text } = await import("react-native");
  const { createElement } = await import("react");
  return {
    Link: ({ children }: { children?: import("react").ReactNode }) => createElement(Text, { accessibilityRole: "link" }, children),
  };
});
vi.mock("expo-router/react-navigation", async () => ({ HeaderHeightContext: (await import("react")).createContext(0) }));
vi.mock("../src/queue/QueueUserView", async () => ({ QueueUserView: await stub("Visitor queue") }));
vi.mock("../src/queue/OperatorQueueView", async () => ({ OperatorQueueView: await stub("Desk queue") }));
vi.mock("../src/clinic/ClinicView", async () => ({ ClinicView: await stub("Clinic setup") }));
vi.mock("../src/insights/InsightsView", async () => ({ InsightsView: await stub("Clinic insights") }));
vi.mock("../src/profile/ProfileView", async () => ({ ProfileView: await stub("Profile details") }));

async function stub(label: string) {
  const { Text } = await import("react-native");
  const { createElement } = await import("react");
  return () => createElement(Text, null, label);
}

const session = (id: string, role: Role): AuthResponse => ({
  user: { id, email: `${id}@example.test`, name: id, role },
  tokens: { accessToken: `${id}-access`, refreshToken: `${id}-refresh`, expiresIn: 900 },
});

// Signs in the way the sign-in screen does: through AuthProvider's signIn.
let signIn: (s: AuthResponse) => Promise<void> = async () => undefined;
function SignInHandle() {
  signIn = useAuth().signIn;
  return null;
}

let api: FakeApi;

beforeEach(() => {
  api = createFakeApi(API_BASE_URL);
  net.api = api;
  api.on("POST", "/auth/logout", new Response(null, { status: 204 }));
});

afterEach(() => {
  expect(api.unrouted).toEqual([]);
  expect(api.contractErrors).toEqual([]);
  vi.restoreAllMocks();
});

async function renderHome() {
  await render(
    <AuthProvider>
      <SignInHandle />
      <HomeScreen />
    </AuthProvider>,
  );
  expect(await screen.findByText("Sign in")).toBeTruthy();
}

async function signInAs(id: string, role: Role) {
  await act(() => signIn(session(id, role)));
}

const tab = (name: string) => screen.getByRole("tab", { name });
/** The tab shown selected: exactly one, and the one named. */
function expectSelected(name: string) {
  expect(screen.getAllByRole("tab", { selected: true })).toHaveLength(1);
  expect(screen.getByRole("tab", { name, selected: true })).toBeTruthy();
}
const title = () => screen.getByRole("header").props.children as string;

async function signOut() {
  await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
  expect(await screen.findByText("Sign in")).toBeTruthy();
}

describe("home tabs across sign-ins", () => {
  it("opens the next account on its default tab, not the tab the last one left open", async () => {
    await renderHome();
    await signInAs("desk", "OPERATOR");
    await fireEvent.press(tab("Profile"));
    expect(title()).toBe("Profile");
    await signOut();

    await signInAs("owner", "SERVICE_PROVIDER");
    expect(title()).toBe("Queue");
    expect(screen.getByText("Desk queue")).toBeTruthy();
    expect(screen.queryByText("Profile details")).toBeNull();
    expectSelected("Queue");
  });

  it("opens the same account on its default tab when it signs in again", async () => {
    await renderHome();
    await signInAs("desk", "OPERATOR");
    await fireEvent.press(tab("Profile"));
    await signOut();

    await signInAs("desk", "OPERATOR");
    expect(title()).toBe("Queue");
    expect(screen.getByText("Desk queue")).toBeTruthy();
    expectSelected("Queue");
  });

  it.each(["Insights", "Clinic"])(
    "gives a visitor their queue after the owner left %s open, never an empty screen",
    async (ownerTab) => {
      await renderHome();
      await signInAs("owner", "SERVICE_PROVIDER");
      await fireEvent.press(tab(ownerTab));
      expect(title()).toBe(ownerTab);
      await signOut();

      await signInAs("visitor", "USER");
      expect(title()).toBe("Queue");
      expect(screen.getByText("Visitor queue")).toBeTruthy();
      expect(screen.getAllByRole("tab")).toHaveLength(2);
      expectSelected("Queue");
    },
  );
});
