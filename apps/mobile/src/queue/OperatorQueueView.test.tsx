/**
 * Screen tests for the operator desk and its walk-in intake (QM-184), rendered with React Native
 * Testing Library against a fake API (src/test/fakeApi.ts): no request leaves the test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { AccessibilityInfo, Dimensions, Platform, StyleSheet, type ViewStyle } from "react-native";
import { bringBackPlacement, type QueueEntryDto, type ServiceLocationDto } from "@qm/shared";
import { apiError, createFakeApi, deferred, json, offline, type FakeApi } from "../test/fakeApi";
import { focusLog, keyboardFocus, setFocusLanding } from "../test/react-native.mjs";
import { boxesSortedWith, nativeParent } from "../test/nativeFocusGroup";
import { colors, contrastRatio } from "../ui/theme";
import { OperatorQueueView } from "./OperatorQueueView";

// One stable user and authFetch, as AuthProvider gives: the desk's loads depend on their identity.
const auth = vi.hoisted(() => {
  const state = {
    api: null as unknown as { fetch: (path: string, init?: object) => Promise<Response> },
    user: { id: "op-1", email: "desk@example.test", role: "OPERATOR" },
  };
  return { state, value: { user: state.user, authFetch: (path: string, init?: object) => state.api.fetch(path, init) } };
});
vi.mock("../auth/AuthContext", () => ({ API_BASE_URL: "https://api.test/api/v1", useAuth: () => auth.value }));
vi.mock("../api/client", () => ({ apiFetch: auth.value.authFetch }));
// The live stream is the network too; the desk's own loads are what these tests drive.
vi.mock("./useQueueLiveSync", () => ({ useQueueLiveSync: () => "live" }));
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
const HILL: ServiceLocationDto = { ...MAIN, id: "loc-2", name: "Hill Road Clinic", address: "2 Hill Road" };

function entry(overrides: Partial<QueueEntryDto> & Pick<QueueEntryDto, "id" | "tokenNumber">): QueueEntryDto {
  return {
    locationId: MAIN.id,
    patientName: `Patient ${overrides.tokenNumber}`,
    queueDate: "2026-12-18",
    entryType: "WALK_IN",
    status: "WAITING",
    positionAhead: 0,
    createdAt: "2026-12-18T04:00:00.000Z",
    ...overrides,
  };
}

// QM-212: GET /auth/me says whether SMS alerts can be turned on.
const profile = (alerts: { sms: boolean; channel?: "SMS" | "WHATSAPP"; walkIn?: boolean }) =>
  json({
    user: { id: "op-1", name: "Desk", email: "desk@example.test", role: "OPERATOR", phone: null, organizationId: null, organizationName: null },
    alerts,
  });

const live = (entries: QueueEntryDto[]) =>
  json({ location: MAIN, queueDate: "2026-12-18", entries, missed: [], serverTime: "2026-12-18T05:00:00.000Z" });

// QM-216: the fixtures are set on 2026-12-18 at this server time, and the desk compares them with
// the clock (bringBackPlacement), so the tests run on that clock, not on the day they run.
const SERVER_TIME = "2026-12-18T05:00:00.000Z";

let api: FakeApi;
let announce: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // Only Date: the desk's timers and the fake API's promises run as they do on a device.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(SERVER_TIME);
  api = createFakeApi();
  auth.state.api = api;
  auth.state.user.role = "OPERATOR";
  api.on("GET", "/auth/me", apiError(404, "NOT_FOUND", "No profile."));
  api.on("GET", "/queue/locations", json({ locations: [MAIN] }));
  announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
});

afterEach(() => {
  expect(api.unrouted).toEqual([]);
  expect(api.contractErrors).toEqual([]);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("runs on the fixtures' clock, not the device's (QM-216)", () => {
  expect(new Date().toISOString()).toBe(SERVER_TIME);
  // The missed visitor in the QM-201 focus-order test is still inside the bring-back window.
  expect(bringBackPlacement("2026-12-18T04:55:00.000Z")).toBe("original");
});

const button = (name: string) => screen.getByRole("button", { name });

type Instance = ReturnType<typeof screen.getByRole>;
const flatStyle = (element: Instance): ViewStyle => StyleSheet.flatten(element.props.style as ViewStyle) ?? {};

/** The colour painted behind a control: the nearest ancestor's background, else the Screen's paper. */
function surfaceBehind(control: Instance): string {
  for (let node = control.parent; node; node = node.parent) {
    const background = flatStyle(node).backgroundColor;
    if (background) return String(background);
  }
  return colors.paper;
}

/** Focuses the control and returns its focus ring's contrast with the surface behind it (QM-209). */
async function ringContrast(control: Instance): Promise<number> {
  await fireEvent(control, "focus");
  const { outlineWidth, outlineColor } = flatStyle(control);
  expect(outlineWidth).toBe(2);
  return contrastRatio(String(outlineColor), surfaceBehind(control));
}

describe("operator desk", () => {
  it("shows loading until the desk's locations arrive, then the live queue", async () => {
    const locations = deferred();
    const queue = deferred();
    api.on("GET", "/queue/locations", locations.reply);
    api.on("GET", "/queue/live", queue.reply);
    await render(<OperatorQueueView />);
    expect(screen.getByText("Loading the desk...")).toBeTruthy();

    locations.resolve(json({ locations: [MAIN] }));
    expect(await screen.findByText("Loading the live queue...")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Live queue, loading" })).toBeTruthy();

    queue.resolve(live([entry({ id: "e1", tokenNumber: 1, patientName: "Asha" })]));
    expect(await screen.findByRole("header", { name: "Live queue, 1 active" })).toBeTruthy();
    expect(api.call("GET", "/queue/live").query).toBe("locationId=loc-1");
  });

  it("shows the queue: the board, each token's status and its actions", async () => {
    api.on(
      "GET",
      "/queue/live",
      live([
        entry({ id: "e1", tokenNumber: 1, patientName: "Asha", status: "IN_PROGRESS" }),
        entry({ id: "e2", tokenNumber: 2, patientName: "Ravi", status: "WAITING", entryType: "ONLINE", age: 40, gender: "MALE" }),
        entry({ id: "e3", tokenNumber: 3, patientName: "Meera", status: "NOTIFIED" }),
      ]),
    );
    await render(<OperatorQueueView />);

    // The board: the token being served, and how many wait.
    expect(await screen.findByText("Now serving")).toBeTruthy();
    expect(screen.getAllByText("Asha")).toHaveLength(2);
    expect(screen.getByText("2 waiting")).toBeTruthy();
    expect(screen.getByLabelText("Token 2, Ravi, Online, Male, 40 yrs, Waiting")).toBeTruthy();
    expect(screen.getByLabelText("Token 3, Meera, Walk-in, Turn is near")).toBeTruthy();
    expect(button("Complete token 1")).toBeTruthy();
    expect(button("Start token 2")).toBeTruthy();
    expect(button("Start token 3")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start token 1" })).toBeNull();
    expect(screen.getByLabelText("Visit notes for token 1")).toBeTruthy();
  });

  it("shows the empty queue", async () => {
    api.on("GET", "/queue/live", live([]));
    await render(<OperatorQueueView />);
    expect(await screen.findByText("No one is in the queue. Add a walk-in to start.")).toBeTruthy();
    expect(screen.getByText("Up next")).toBeTruthy();
    expect(screen.getByText("No one waiting")).toBeTruthy();
    expect(screen.getByText("0 waiting")).toBeTruthy();
  });

  it("tells an operator with no locations to ask their provider", async () => {
    api.on("GET", "/queue/locations", json({ locations: [] }));
    await render(<OperatorQueueView />);
    expect(
      await screen.findByText("No service locations are assigned to your account yet. Ask your provider to add you."),
    ).toBeTruthy();
  });

  it("shows why the locations or the queue couldn't load, and tries again", async () => {
    api.on(
      "GET",
      "/queue/locations",
      apiError(500, "INTERNAL", "The server had a problem."),
      json({ locations: [MAIN] }),
    );
    api.on("GET", "/queue/live", apiError(503, "UNAVAILABLE", "The queue is unavailable."), live([]));
    await render(<OperatorQueueView />);

    expect((await screen.findByRole("alert")).props.children).toBe("The server had a problem.");
    await fireEvent.press(button("Try again"));

    expect(await screen.findByText("The queue is unavailable.")).toBeTruthy();
    expect(screen.getByText("Queue unavailable")).toBeTruthy();
    await fireEvent.press(button("Try again"));
    expect(await screen.findByText("No one is in the queue. Add a walk-in to start.")).toBeTruthy();
  });

  it("calls the next token and reloads the queue", async () => {
    const called = deferred();
    api.on(
      "GET",
      "/queue/live",
      live([entry({ id: "e1", tokenNumber: 1, patientName: "Asha" })]),
      live([entry({ id: "e1", tokenNumber: 1, patientName: "Asha", status: "NOTIFIED" })]),
    );
    api.on("POST", "/queue/call-next", called.reply);
    await render(<OperatorQueueView />);
    await screen.findByText("1 waiting");

    await fireEvent.press(button("Call next"));
    expect(button("Calling...").props.accessibilityState).toEqual({ disabled: true, busy: true });
    // A second press while the first is in flight calls nobody else.
    await fireEvent.press(button("Calling..."));
    expect(api.callsTo("POST", "/queue/call-next")).toHaveLength(1);
    expect(api.call("POST", "/queue/call-next").body).toEqual({ locationId: "loc-1" });

    called.resolve(json({ entry: entry({ id: "e1", tokenNumber: 1, status: "NOTIFIED" }) }));
    expect(await screen.findByLabelText("Token 1, Asha, Walk-in, Turn is near")).toBeTruthy();
    expect(button("Call next")).toBeTruthy();
    expect(api.callsTo("GET", "/queue/live")).toHaveLength(2);
  });

  it("shows a refused call next", async () => {
    api.on("GET", "/queue/live", live([]));
    api.on("POST", "/queue/call-next", apiError(409, "QUEUE_EMPTY", "No one is waiting."));
    await render(<OperatorQueueView />);
    await screen.findByText("0 waiting");

    await fireEvent.press(button("Call next"));
    expect(await screen.findByText("No one is waiting.")).toBeTruthy();
  });

  it("keeps each row's controls in the row's own keyboard focus order on Android (QM-201)", async () => {
    api.on(
      "GET",
      "/queue/live",
      json({
        location: MAIN,
        queueDate: "2026-12-18",
        entries: [
          entry({ id: "e1", tokenNumber: 1, patientName: "Asha", status: "IN_PROGRESS" }),
          entry({ id: "e2", tokenNumber: 2, patientName: "Ravi" }),
        ],
        missed: [{ id: "m1", tokenNumber: 5, patientName: "Kiran", entryType: "WALK_IN", missedAt: "2026-12-18T04:55:00.000Z" }],
        serverTime: "2026-12-18T05:00:00.000Z",
      }),
    );
    await render(<OperatorQueueView />);
    await screen.findByRole("button", { name: "Start token 2" });

    // Sorted with the painted list or row around them, a row's buttons came before its token, and
    // every row's first button before any row's second.
    const controls = [
      button("Complete token 1"),
      screen.getByLabelText("Visit notes for token 1"),
      button("Start token 2"),
      button("Mark token 2 as no-show"),
      button("Remove token 2"),
      button("Bring back: token 5"),
    ];
    for (const control of controls) expect(boxesSortedWith(control)).toEqual([]);

    await fireEvent.press(button("Remove token 2"));
    expect(boxesSortedWith(button("Confirm removing token 2"))).toEqual([]);
    expect(boxesSortedWith(button("Keep token 2"))).toEqual([]);
  });

  it("keeps the queue column's controls apart from the walk-in panel in Android's focus order on a wide screen (QM-204)", async () => {
    // The stand-in's window is one object, so a wide tablet is set on it for this test only.
    const screenSize = Dimensions.get("window");
    const phoneWidth = screenSize.width;
    screenSize.width = 1024;
    try {
      api.on("GET", "/queue/live", live([entry({ id: "e2", tokenNumber: 2, patientName: "Ravi" })]));
      await render(<OperatorQueueView />);
      await screen.findByRole("button", { name: "Start token 2" });

      // Side by side, the tall walk-in panel overlaps the whole queue column. Mounted beside it, the
      // column's content was sorted into one row with it by left edge: the panel, then the list at
      // the column's left edge, and only then the right-aligned Refresh in the column's header.
      const panel = nativeParent(screen.getByText("Add a walk-in"));
      expect(StyleSheet.flatten(panel?.props.style as ViewStyle)).toMatchObject({ flex: 1 }); // the side-by-side column
      const besideThePanel = nativeParent(panel!);
      // The list holds its rows (QM-201), so it stands for them: a row's button is mounted in its row,
      // the row in the list.
      const list = nativeParent(nativeParent(button("Start token 2"))!)!;
      for (const view of [button("Refresh"), list]) {
        expect(nativeParent(view)).not.toBe(besideThePanel);
      }
    } finally {
      screenSize.width = phoneWidth;
    }
  });

  // QM-209: the ink focus ring was drawn on the ink board and Undo bar, where it couldn't be seen.
  describe("on Android, the controls on the dark board and Undo bar", () => {
    const os = Platform.OS;
    beforeEach(() => {
      Platform.OS = "android";
    });
    afterEach(() => {
      Platform.OS = os;
    });

    it("draw a focus ring with at least 3:1 against the dark surface behind them", async () => {
      api.on(
        "GET",
        "/queue/live",
        live([entry({ id: "e1", tokenNumber: 1, patientName: "Asha" })]),
        live([entry({ id: "e1", tokenNumber: 1, patientName: "Asha", status: "IN_PROGRESS" })]),
      );
      api.on("PATCH", "/queue/e1/status", json({ entry: entry({ id: "e1", tokenNumber: 1 }) }));
      await render(<OperatorQueueView />);
      await screen.findByText("1 waiting");

      expect(surfaceBehind(button("Call next"))).not.toBe(surfaceBehind(button("Refresh")));
      expect(await ringContrast(button("Call next"))).toBeGreaterThanOrEqual(3);
      expect(await ringContrast(button("Refresh"))).toBeGreaterThanOrEqual(3); // on the light page

      await fireEvent.press(button("Start token 1"));
      await screen.findByText("Token 1 started.");
      expect(await ringContrast(button("Undo: Token 1 started."))).toBeGreaterThanOrEqual(3);
    });
  });

  // QM-210: after a No-show or Start made with the keyboard, the acted-on button went (its row left the
  // list, or Start became Complete) and Android moved focus on to the walk-in Name field, three Shift+Tabs
  // past the Undo bar and its 10-second offer.
  describe("on Android, keyboard focus after a desk action that offers Undo", () => {
    const os = Platform.OS;
    beforeEach(() => {
      Platform.OS = "android";
    });
    afterEach(() => {
      Platform.OS = os;
      setFocusLanding(null);
    });

    /** Whether the control has keyboard focus: on Android it draws the focus ring only then (QM-206). */
    const hasFocus = (control: Instance) => flatStyle(control).outlineWidth === 2;

    /** Tab to the control, then Enter. */
    async function keyPress(name: string) {
      await fireEvent(await screen.findByRole("button", { name }), "focus");
      await fireEvent.press(button(name));
    }

    const asha = entry({ id: "e1", tokenNumber: 1, patientName: "Asha", status: "IN_PROGRESS" });
    const ravi = entry({ id: "e2", tokenNumber: 2, patientName: "Ravi" });
    const meera = entry({ id: "e3", tokenNumber: 3, patientName: "Meera" });

    it.each([
      {
        action: "Mark token 2 as no-show",
        offer: "Token 2 marked as missed.",
        after: [asha, meera],
      },
      {
        action: "Start token 2",
        offer: "Token 2 started.",
        after: [asha, { ...ravi, status: "IN_PROGRESS" as const }, meera],
      },
      { action: "Complete token 1", offer: "Token 1 completed.", after: [ravi, meera] },
    ])("moves to Undo after $action is pressed with the keyboard", async ({ action, offer, after }) => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live(after));
      const answer = deferred();
      api.on("PATCH", action.endsWith("1") ? "/queue/e1/status" : "/queue/e2/status", answer.reply);
      await render(<OperatorQueueView />);

      await keyPress(action);
      // Android moves focus off a view that is disabled, to the first control on the page, so the
      // pressed button must stay enabled while its request runs, though a second press does nothing.
      expect(keyboardFocus()).toBe(action);
      await fireEvent.press(button(action));
      expect(api.calls.filter((c) => c.method === "PATCH")).toHaveLength(1);

      await act(async () => answer.resolve(json({ entry: ravi })));
      await screen.findByText(offer);
      await waitFor(() => expect(api.callsTo("GET", "/queue/live")).toHaveLength(2));

      await waitFor(() => expect(keyboardFocus()).toBe(`Undo: ${offer}`));
      expect(hasFocus(button(`Undo: ${offer}`))).toBe(true);
      expect(announce).toHaveBeenCalledWith(`${offer} Undo available for 10 seconds.`);
    });

    it("leaves focus alone after a tap, when no control had keyboard focus", async () => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live([asha, meera]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      await render(<OperatorQueueView />);

      await fireEvent.press(await screen.findByRole("button", { name: "Mark token 2 as no-show" }));
      await screen.findByText("Token 2 marked as missed.");
      await waitFor(() => expect(screen.queryByRole("button", { name: "Start token 2" })).toBeNull());

      expect(hasFocus(button("Undo: Token 2 marked as missed."))).toBe(false);
    });

    it("goes from Undo to the token's row once the undo is done", async () => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live([asha, meera]), live([asha, ravi, meera]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      await render(<OperatorQueueView />);

      await fireEvent(await screen.findByRole("button", { name: "Mark token 2 as no-show" }), "focus");
      await fireEvent.press(button("Mark token 2 as no-show"));
      await waitFor(() => expect(hasFocus(button("Undo: Token 2 marked as missed."))).toBe(true));

      await fireEvent.press(button("Undo: Token 2 marked as missed."));
      await waitFor(() => expect(screen.queryByText("Token 2 marked as missed.")).toBeNull());
      await waitFor(() => expect(hasFocus(button("Start token 2"))).toBe(true));
    });

    it("stays put when the operator taps Undo after a keyed action", async () => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live([asha, meera]), live([asha, ravi, meera]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      await render(<OperatorQueueView />);

      await fireEvent(await screen.findByRole("button", { name: "Mark token 2 as no-show" }), "focus");
      await fireEvent.press(button("Mark token 2 as no-show"));
      await waitFor(() => expect(hasFocus(button("Undo: Token 2 marked as missed."))).toBe(true));

      // Android keeps focus on a view that took it through hasTVPreferredFocus when touch mode
      // starts, and sends no blur; the touch itself says the keyboard is no longer in use.
      await fireEvent(button("Undo: Token 2 marked as missed."), "touchStart");
      await fireEvent.press(button("Undo: Token 2 marked as missed."));
      await waitFor(() => expect(screen.queryByText("Token 2 marked as missed.")).toBeNull());
      await screen.findByRole("button", { name: "Start token 2" });
      await waitFor(() => expect(api.callsTo("GET", "/queue/live")).toHaveLength(3));
      expect(hasFocus(button("Start token 2"))).toBe(false);
    });

    it("stays on Undo when the last row leaves the list, and goes to the row an undo brings back", async () => {
      api.on("GET", "/queue/live", live([ravi]), live([]), live([ravi]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      await render(<OperatorQueueView />);

      await keyPress("Mark token 2 as no-show");
      await screen.findByText("No one is in the queue. Add a walk-in to start.");
      expect(keyboardFocus()).toBe("Undo: Token 2 marked as missed.");

      await fireEvent.press(button("Undo: Token 2 marked as missed."));
      await waitFor(() => expect(keyboardFocus()).toBe("Start token 2"));
    });

    it("goes from Undo to the token's row when the undo fails", async () => {
      const started = { ...ravi, status: "IN_PROGRESS" as const };
      api.on("GET", "/queue/live", live([asha, ravi]), live([asha, started]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }), offline);
      await render(<OperatorQueueView />);

      await keyPress("Start token 2");
      await waitFor(() => expect(keyboardFocus()).toBe("Undo: Token 2 started."));
      await fireEvent.press(button("Undo: Token 2 started."));
      await screen.findByText("Network error while updating token status.");
      await waitFor(() => expect(keyboardFocus()).toBe("Complete token 2"));
    });

    it("moves to Undo even when a live update takes the row away before the answer", async () => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live([asha, meera]));
      const answer = deferred();
      api.on("PATCH", "/queue/e2/status", answer.reply);
      await render(<OperatorQueueView />);

      await keyPress("Mark token 2 as no-show");
      await fireEvent.press(button("Refresh"));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Start token 2" })).toBeNull());
      await act(async () => answer.resolve(json({ entry: ravi })));
      await waitFor(() => expect(keyboardFocus()).toBe("Undo: Token 2 marked as missed."));
    });

    it("leaves a field the operator types in before the answer", async () => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live([asha, meera]));
      const answer = deferred();
      api.on("PATCH", "/queue/e2/status", answer.reply);
      await render(<OperatorQueueView />);

      await keyPress("Mark token 2 as no-show");
      await fireEvent(screen.getByLabelText("Name"), "focus");
      const typing = keyboardFocus();
      await act(async () => answer.resolve(json({ entry: ravi })));
      await screen.findByText("Token 2 marked as missed.");
      await waitFor(() => expect(screen.queryByRole("button", { name: "Start token 2" })).toBeNull());
      expect(keyboardFocus()).toBe(typing);
      expect(hasFocus(button("Undo: Token 2 marked as missed."))).toBe(false);
    });

    // Remove offers no Undo, and its button goes with the row.
    it.each([
      ["the row now in its place", [asha, ravi, meera], [asha, meera], "Start token 3"],
      ["Refresh when no rows are left", [ravi], [], "Refresh"],
      ["its row while the removed token is still listed", [asha, ravi], [asha, ravi], "Start token 2"],
    ])("after Remove, goes to %s", async (_case, before, after, target) => {
      api.on("GET", "/queue/live", live(before), live(after));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      await render(<OperatorQueueView />);

      await keyPress("Remove token 2");
      await keyPress("Confirm removing token 2");
      await waitFor(() => expect(keyboardFocus()).toBe(target));
      expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
    });

    it.each(["Start token 2", "Mark token 2 as no-show", "Complete token 1"])("stays on %s when it fails", async (action) => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]));
      api.on("PATCH", action.endsWith("1") ? "/queue/e1/status" : "/queue/e2/status", offline);
      await render(<OperatorQueueView />);

      await keyPress(action);
      await screen.findByText("Network error while updating token status.");
      await waitFor(() => expect(button(action).props.accessibilityState).toEqual({ disabled: false, busy: false }));
      expect(keyboardFocus()).toBe(action);
      expect(hasFocus(button(action))).toBe(true);
    });

    it.each([
      ["the row's new button", [asha, { ...ravi, status: "IN_PROGRESS" as const }, meera], "Complete token 2"],
      ["the row now in its place", [asha, meera], "Start token 3"],
    ])("goes to %s when another desk moved the token first", async (_case, after, target) => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live(after));
      api.on("PATCH", "/queue/e2/status", apiError(409, "STATUS_CHANGED", "Changed."));
      await render(<OperatorQueueView />);

      await keyPress("Start token 2");
      await screen.findByText("Token 2 changed at another desk. The queue has been refreshed.");
      await waitFor(() => expect(keyboardFocus()).toBe(target));
    });

    it("stays on No-show when another desk only started the token", async () => {
      api.on("GET", "/queue/live", live([ravi, meera]), live([{ ...ravi, status: "IN_PROGRESS" }, meera]));
      api.on("PATCH", "/queue/e2/status", apiError(409, "STATUS_CHANGED", "Changed."));
      await render(<OperatorQueueView />);

      await keyPress("Mark token 2 as no-show");
      await screen.findByRole("button", { name: "Complete token 2" });
      expect(keyboardFocus()).toBe("Mark token 2 as no-show");
    });

    // Android's own move, once the focused button goes, may land on a text field or inside the queue.
    it.each(["Name", "Refresh", "Start token 1"])("after Remove, moves on from %s if Android put focus there", async (landing) => {
      setFocusLanding(landing);
      const first = entry({ id: "e1", tokenNumber: 1 });
      api.on("GET", "/queue/live", live([first, ravi, meera]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      await render(<OperatorQueueView />);
      await keyPress("Remove token 2");
      const refreshed = deferred();
      api.on("GET", "/queue/live", refreshed.reply);
      await keyPress("Confirm removing token 2");
      // The question closes before the refresh takes the row away.
      await waitFor(() => expect(keyboardFocus()).toBe("Start token 2"));
      await act(async () => refreshed.resolve(live([first, meera])));
      await waitFor(() => expect(keyboardFocus()).toBe("Start token 3"));
    });

    it("leaves the operator where they went while Remove ran", async () => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live([asha, meera]));
      const answer = deferred();
      api.on("PATCH", "/queue/e2/status", answer.reply);
      await render(<OperatorQueueView />);
      await keyPress("Remove token 2");
      await keyPress("Confirm removing token 2");
      await fireEvent(button("Start token 3"), "focus");
      await act(async () => answer.resolve(json({ entry: ravi })));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Start token 2" })).toBeNull());
      expect(keyboardFocus()).toBe("Start token 3");
      expect(button("Start token 3").props.hasTVPreferredFocus).toBe(false); // nothing left waiting to take focus
    });

    it("goes back to the row's first action after Keep in the Remove question", async () => {
      api.on("GET", "/queue/live", live([asha, ravi]));
      await render(<OperatorQueueView />);
      await keyPress("Remove token 2");
      await keyPress("Keep token 2");
      await waitFor(() => expect(keyboardFocus()).toBe("Start token 2"));
    });

    it.each(["a touch", "typing in a field"])("takes no focus after %s while an undo is refreshing", async (move) => {
      api.on("GET", "/queue/live", live([asha, ravi]), live([asha]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      await render(<OperatorQueueView />);
      await keyPress("Mark token 2 as no-show");
      await waitFor(() => expect(keyboardFocus()).toBe("Undo: Token 2 marked as missed."));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Start token 2" })).toBeNull());

      const refreshed = deferred();
      api.on("GET", "/queue/live", refreshed.reply);
      await fireEvent.press(button("Undo: Token 2 marked as missed."));
      await waitFor(() => expect(api.callsTo("GET", "/queue/live")).toHaveLength(3));
      const name = screen.getByLabelText("Name");
      await fireEvent(name, move === "a touch" ? "touchStart" : "focus");
      await act(async () => refreshed.resolve(live([asha, ravi])));
      await screen.findByRole("button", { name: "Start token 2" });
      await waitFor(() => expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull());
      expect(hasFocus(button("Start token 2"))).toBe(false);
      expect(button("Start token 2").props.hasTVPreferredFocus).toBe(false);
    });

    /** A finger leaving the page, with this many still on it. */
    const fingerUp = (left = 0) =>
      fireEvent(screen.getByText("Live queue"), "touchEnd", { nativeEvent: { touches: Array(left).fill({}) } });

    /** A finger on the page and off again, as a scroll is. */
    async function touchPage() {
      await fireEvent(screen.getByText("Live queue"), "touchStart");
      await fingerUp();
    }

    it("takes a tap for a tap when a palm on the page lifts before the finger", async () => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live([asha, meera]), live([asha]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      api.on("PATCH", "/queue/e3/status", json({ entry: meera }));
      await render(<OperatorQueueView />);
      await keyPress("Mark token 2 as no-show");
      await waitFor(() => expect(hasFocus(button("Undo: Token 2 marked as missed."))).toBe(true));

      await fireEvent(screen.getByText("Live queue"), "touchStart"); // the palm
      await fireEvent(button("Mark token 3 as no-show"), "touchStart");
      await fingerUp(1);
      await fireEvent.press(button("Mark token 3 as no-show"));
      await fingerUp();
      await screen.findByText("Token 3 marked as missed.");
      await waitFor(() => expect(screen.queryByRole("button", { name: "Start token 3" })).toBeNull());
      expect(hasFocus(button("Undo: Token 3 marked as missed."))).toBe(false);
    });

    // A view that took focus through hasTVPreferredFocus keeps it when a touch starts, with no blur.
    it("shows no ring on Undo after a touch, nor on the next offer when that is tapped", async () => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live([asha, meera]), live([asha]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      api.on("PATCH", "/queue/e3/status", json({ entry: meera }));
      await render(<OperatorQueueView />);
      await keyPress("Mark token 2 as no-show");
      await waitFor(() => expect(hasFocus(button("Undo: Token 2 marked as missed."))).toBe(true));

      await fireEvent(button("Mark token 3 as no-show"), "touchStart");
      expect(hasFocus(button("Undo: Token 2 marked as missed."))).toBe(false);
      await fireEvent.press(button("Mark token 3 as no-show"));
      await fingerUp();
      await screen.findByText("Token 3 marked as missed.");
      await waitFor(() => expect(screen.queryByRole("button", { name: "Start token 3" })).toBeNull());
      expect(hasFocus(button("Undo: Token 3 marked as missed."))).toBe(false);

      // The next Tab shows where focus is again.
      await fireEvent(button("Complete token 1"), "focus");
      expect(hasFocus(button("Complete token 1"))).toBe(true);
    });

    it("still follows a key press on Undo, and then on the row, after the page was scrolled by touch", async () => {
      const started = { ...ravi, status: "IN_PROGRESS" as const };
      api.on("GET", "/queue/live", live([asha, ravi]), live([asha, started]), live([asha, ravi]), live([asha, started]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      await render(<OperatorQueueView />);
      await keyPress("Start token 2");
      await waitFor(() => expect(keyboardFocus()).toBe("Undo: Token 2 started."));

      await touchPage();
      await fireEvent.press(button("Undo: Token 2 started.")); // Enter: no touch, and no new focus event
      await waitFor(() => expect(keyboardFocus()).toBe("Start token 2"));
      expect(hasFocus(button("Start token 2"))).toBe(true);

      await touchPage();
      await fireEvent.press(button("Start token 2"));
      await waitFor(() => expect(keyboardFocus()).toBe("Undo: Token 2 started."));
      expect(hasFocus(button("Undo: Token 2 started."))).toBe(true);
    });

    it("leaves no move waiting when the desk itself goes from the screen", async () => {
      api.on("GET", "/queue/locations", json({ locations: [MAIN] }), json({ locations: [] }), json({ locations: [MAIN] }));
      api.on("GET", "/queue/live", live([asha, ravi]));
      api.on("PATCH", "/queue/e2/status", apiError(403, "FORBIDDEN", "Not yours."));
      await render(<OperatorQueueView />);
      await keyPress("Start token 2");
      await fireEvent.press(await screen.findByRole("button", { name: "Try again" }));
      await screen.findByRole("button", { name: "Start token 2" });
      expect(button("Refresh").props.hasTVPreferredFocus).toBe(false);
      expect(hasFocus(button("Refresh"))).toBe(false);
    });

    it("goes to the token's row after Bring back", async () => {
      const missedRavi = { id: "e2", tokenNumber: 2, patientName: "Ravi", entryType: "WALK_IN", missedAt: "2026-12-18T04:55:00.000Z" };
      const withMissed = json({ location: MAIN, queueDate: "2026-12-18", entries: [asha], missed: [missedRavi], serverTime: SERVER_TIME });
      api.on("GET", "/queue/live", withMissed, live([asha, ravi]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      await render(<OperatorQueueView />);

      await keyPress("Bring back: token 2");
      await waitFor(() => expect(keyboardFocus()).toBe("Start token 2"));
    });

    it("stays nowhere when an action tapped after keyboard use fails or removes its row", async () => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live([asha, meera]));
      api.on("PATCH", "/queue/e2/status", offline, json({ entry: ravi }));
      await render(<OperatorQueueView />);
      const tap = async (name: string) => {
        await fireEvent(button(name), "touchStart");
        await fireEvent.press(button(name));
      };
      // Android clears focus from an ordinary button when a touch starts, and sends its blur.
      await fireEvent(await screen.findByRole("button", { name: "Start token 2" }), "focus");
      await fireEvent(button("Start token 2"), "blur");

      await tap("Start token 2");
      await screen.findByText("Network error while updating token status.");
      await tap("Remove token 2");
      await tap("Confirm removing token 2");
      await waitFor(() => expect(screen.queryByRole("button", { name: "Start token 2" })).toBeNull());
      expect(keyboardFocus()).toBeNull();
    });

    /** A keyed No-show on token 2, its Undo focused and the row gone; the offer's 10 seconds on fake timers. */
    async function keyedNoShowOnTimers() {
      // Date stays on the fixtures' clock (QM-216); the timers advance with real time, so waitFor polls.
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(SERVER_TIME);
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live([asha, meera]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      await render(<OperatorQueueView />);

      await fireEvent(await screen.findByRole("button", { name: "Mark token 2 as no-show" }), "focus");
      await fireEvent.press(button("Mark token 2 as no-show"));
      await waitFor(() => expect(hasFocus(button("Undo: Token 2 marked as missed."))).toBe(true));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Start token 2" })).toBeNull());
    }

    async function offerRunsOut() {
      await act(async () => {
        vi.advanceTimersByTime(10_000);
      });
      expect(screen.queryByText("Token 2 marked as missed.")).toBeNull();
    }

    it("goes from Undo to the row now in the token's place when the offer runs out", async () => {
      await keyedNoShowOnTimers();
      await offerRunsOut();
      await waitFor(() => expect(hasFocus(button("Start token 3"))).toBe(true));
    });

    /** Enter, Space or a screen reader's activation: Android sends a click, which has no touches. */
    const enter = (name: string) => fireEvent(button(name), "press", { nativeEvent: {} });
    const patches = () => api.calls.filter((c) => c.method === "PATCH");

    it("starts no one when Enter, meant for Undo, comes just after the offer ran out", async () => {
      await keyedNoShowOnTimers();
      await offerRunsOut();
      await waitFor(() => expect(keyboardFocus()).toBe("Start token 3"));
      await enter("Start token 3");
      expect(patches()).toHaveLength(1); // the No-show
      expect(announce).toHaveBeenCalledWith("Focus just moved to Start token 3. Press again to use it.");

      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      api.on("PATCH", "/queue/e3/status", json({ entry: meera }));
      await enter("Start token 3");
      await waitFor(() => expect(patches()).toHaveLength(2));
    });

    it.each(["Refresh", "Start token 1"])("starts no one either when Android put focus on %s first", async (landing) => {
      setFocusLanding(landing);
      await keyedNoShowOnTimers();
      await offerRunsOut();
      await waitFor(() => expect(keyboardFocus()).toBe("Start token 3"));
      await enter("Start token 3");
      expect(patches()).toHaveLength(1); // the No-show
    });

    it("acts at once on a tap where focus just moved", async () => {
      await keyedNoShowOnTimers();
      await offerRunsOut();
      await waitFor(() => expect(keyboardFocus()).toBe("Start token 3"));
      api.on("PATCH", "/queue/e3/status", json({ entry: meera }));
      await fireEvent.press(button("Start token 3"));
      await waitFor(() => expect(patches()).toHaveLength(2));
    });

    it("acts at once on Enter on Undo, whose offer is short", async () => {
      await keyedNoShowOnTimers();
      await enter("Undo: Token 2 marked as missed.");
      await waitFor(() => expect(patches()).toHaveLength(2));
    });

    it("leaves the neighbour alone when Enter is pressed twice on Confirm removing", async () => {
      api.on("GET", "/queue/live", live([asha, ravi, meera]), live([asha, meera]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      await render(<OperatorQueueView />);
      await keyPress("Remove token 2");
      await keyPress("Confirm removing token 2");
      await waitFor(() => expect(keyboardFocus()).toBe("Start token 3"));
      await enter("Start token 3");
      expect(patches()).toHaveLength(1); // the removal
    });

    it("stays put when the offer runs out after a tap outside the queue", async () => {
      await keyedNoShowOnTimers();
      // A walk-in chip takes no focus from a tap, so Undo keeps it with no blur; the touch is what tells.
      await fireEvent(screen.getByRole("radio", { name: "Male" }), "touchStart");
      await offerRunsOut();
      // Give a focus move the same renders the test above lets it take, before saying none came.
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      });
      expect(hasFocus(button("Start token 3"))).toBe(false);
    });

    it("forgets the focus Undo had once the offer went after a touch, so a screen reader's press moves none", async () => {
      await keyedNoShowOnTimers();
      await touchPage();
      await offerRunsOut();
      api.on("PATCH", "/queue/e3/status", json({ entry: meera }));
      await fireEvent.press(button("Mark token 3 as no-show")); // TalkBack's activation: no touch, no focus event
      await screen.findByText("Token 3 marked as missed.");
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      });
      expect(hasFocus(button("Undo: Token 3 marked as missed."))).toBe(false);
    });
  });

  // The browser gives a disabled button no focus, and Undo is disabled until the action's refresh is in.
  describe("on the web, keyboard focus after a desk action that offers Undo", () => {
    const os = Platform.OS;
    const page = globalThis as { document?: unknown };
    const hadDocument = page.document;
    const focusOn = (activeElement: unknown) => {
      page.document = { activeElement, addEventListener: () => undefined, removeEventListener: () => undefined };
    };
    const NOTHING = { tagName: "BODY" };
    const NAME_FIELD = { tagName: "INPUT", type: "text" };
    beforeEach(() => {
      Platform.OS = "web";
      focusOn(NOTHING);
      focusLog.length = 0;
    });
    afterEach(() => {
      Platform.OS = os;
      page.document = hadDocument;
    });
    const ravi = entry({ id: "e2", tokenNumber: 2, patientName: "Ravi" });
    const UNDO = "Undo: Token 2 marked as missed.";

    /** No-show on token 2, saved, with the refresh after it still running. */
    async function noShow() {
      const refreshed = deferred();
      api.on("GET", "/queue/live", live([ravi]), refreshed.reply, live([ravi]));
      api.on("PATCH", "/queue/e2/status", json({ entry: ravi }));
      await render(<OperatorQueueView />);
      await fireEvent.press(await screen.findByRole("button", { name: "Mark token 2 as no-show" }));
      await screen.findByText("Token 2 marked as missed.");
      return () => act(async () => refreshed.resolve(live([])));
    }

    it("goes to Undo once it can be pressed, then to the row the undo brings back", async () => {
      const refresh = await noShow();
      await refresh();
      await waitFor(() => expect(focusLog).toEqual([UNDO]));
      await fireEvent.press(button(UNDO));
      await waitFor(() => expect(focusLog).toEqual([UNDO, "Start token 2"]));
    });

    // A browser sends a tap's click after its touchend.
    it("stays put when Undo is tapped", async () => {
      const refresh = await noShow();
      await refresh();
      await waitFor(() => expect(focusLog).toEqual([UNDO]));
      await fireEvent(button(UNDO), "touchStart");
      await fireEvent(button(UNDO), "touchEnd", { nativeEvent: { touches: [] } });
      await fireEvent.press(button(UNDO));
      await screen.findByRole("button", { name: "Start token 2" });
      await waitFor(() => expect(screen.queryByRole("button", { name: UNDO })).toBeNull());
      expect(focusLog).toEqual([UNDO]);
    });

    it("leaves a field the operator types in during the refresh", async () => {
      const refresh = await noShow();
      focusOn(NAME_FIELD);
      await refresh();
      await waitFor(() => expect(button(UNDO).props.accessibilityState).toMatchObject({ disabled: false }));
      expect(focusLog).toEqual([]);
    });

    it("leaves a field the operator types in while the undo runs", async () => {
      const refresh = await noShow();
      await refresh();
      await waitFor(() => expect(focusLog).toEqual([UNDO]));
      // A browser may send no blur for a focused button that is disabled, so Undo still looks focused.
      const answer = deferred();
      api.on("PATCH", "/queue/e2/status", answer.reply);
      await fireEvent.press(button(UNDO));
      focusOn(NAME_FIELD);
      await act(async () => answer.resolve(json({ entry: ravi })));
      await waitFor(() => expect(screen.queryByRole("button", { name: UNDO })).toBeNull());
      expect(focusLog).toEqual([UNDO]);
    });
  });

  it("starts a token, then undoes it", async () => {
    api.on(
      "GET",
      "/queue/live",
      live([entry({ id: "e1", tokenNumber: 1, patientName: "Asha" })]),
      live([entry({ id: "e1", tokenNumber: 1, patientName: "Asha", status: "IN_PROGRESS" })]),
      live([entry({ id: "e1", tokenNumber: 1, patientName: "Asha" })]),
    );
    api.on("PATCH", "/queue/e1/status", json({ entry: entry({ id: "e1", tokenNumber: 1 }) }));
    await render(<OperatorQueueView />);

    await fireEvent.press(await screen.findByRole("button", { name: "Start token 1" }));
    expect(await screen.findByText("Token 1 started.")).toBeTruthy();
    expect(announce).toHaveBeenCalledWith("Token 1 started. Undo available for 10 seconds.");
    expect(button("Complete token 1")).toBeTruthy();
    expect(boxesSortedWith(button("Undo: Token 1 started."))).toEqual([]); // QM-201

    await fireEvent.press(button("Undo: Token 1 started."));
    await waitFor(() => expect(screen.queryByText("Token 1 started.")).toBeNull());
    expect(button("Start token 1")).toBeTruthy();
    expect(api.callsTo("PATCH", "/queue/e1/status").map((c) => c.body)).toEqual([
      { status: "IN_PROGRESS", expectedStatus: "WAITING" },
      { status: "WAITING", expectedStatus: "IN_PROGRESS" },
    ]);
  });

  it("completes a token with its visit notes, and marks a no-show", async () => {
    api.on(
      "GET",
      "/queue/live",
      live([
        entry({ id: "e1", tokenNumber: 1, patientName: "Asha", status: "IN_PROGRESS" }),
        entry({ id: "e2", tokenNumber: 2, patientName: "Ravi" }),
      ]),
    );
    api.on("PATCH", "/queue/e1/status", json({ entry: entry({ id: "e1", tokenNumber: 1 }) }));
    api.on("PATCH", "/queue/e2/status", json({ entry: entry({ id: "e2", tokenNumber: 2 }) }));
    await render(<OperatorQueueView />);

    await fireEvent.changeText(await screen.findByLabelText("Visit notes for token 1"), "Follow up next week");
    await fireEvent.press(button("Complete token 1"));
    expect(await screen.findByText("Token 1 completed.")).toBeTruthy();
    expect(api.call("PATCH", "/queue/e1/status").body).toEqual({
      status: "COMPLETED",
      notes: "Follow up next week",
      expectedStatus: "IN_PROGRESS",
    });

    await fireEvent.press(button("Mark token 2 as no-show"));
    expect(await screen.findByText("Token 2 marked as missed.")).toBeTruthy();
    expect(api.call("PATCH", "/queue/e2/status").body).toEqual({ status: "NO_SHOW", expectedStatus: "WAITING" });
  });

  it("says when another desk moved the token first, and refreshes", async () => {
    api.on("GET", "/queue/live", live([entry({ id: "e1", tokenNumber: 1, patientName: "Asha" })]));
    api.on("PATCH", "/queue/e1/status", apiError(409, "STATUS_CHANGED", "Changed."));
    await render(<OperatorQueueView />);

    await fireEvent.press(await screen.findByRole("button", { name: "Start token 1" }));
    expect(await screen.findByText("Token 1 changed at another desk. The queue has been refreshed.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
    expect(api.callsTo("GET", "/queue/live")).toHaveLength(2);
  });

  it("reports a status change lost to the network", async () => {
    api.on("GET", "/queue/live", live([entry({ id: "e1", tokenNumber: 1, patientName: "Asha" })]));
    api.on("PATCH", "/queue/e1/status", offline);
    await render(<OperatorQueueView />);

    await fireEvent.press(await screen.findByRole("button", { name: "Start token 1" }));
    expect(await screen.findByText("Network error while updating token status.")).toBeTruthy();
  });

  // QM-236: the desk kept one row's mark, so a second row's action took the first's, and the first
  // of the two to end cleared it for both.
  describe("two actions at once", () => {
    const asha = entry({ id: "e1", tokenNumber: 1, patientName: "Asha" });
    const ravi = entry({ id: "e2", tokenNumber: 2, patientName: "Ravi" });
    const UNDO = "Undo: Token 1 marked as missed.";
    const isBusy = (name: string) => button(name).props.accessibilityState.busy === true;
    const isDisabled = (name: string) => button(name).props.accessibilityState.disabled === true;
    const failed = () => apiError(500, "INTERNAL", "The server had a problem.");
    const release = (answer: ReturnType<typeof deferred>, res: Response) => act(async () => answer.resolve(res));

    /** Start pressed on both rows, neither answered yet. */
    async function startBoth() {
      const answers = { first: deferred(), second: deferred() };
      api.on("GET", "/queue/live", live([asha, ravi]));
      api.on("PATCH", "/queue/e1/status", answers.first.reply);
      api.on("PATCH", "/queue/e2/status", answers.second.reply);
      await render(<OperatorQueueView />);
      await fireEvent.press(await screen.findByRole("button", { name: "Start token 1" }));
      expect(isDisabled("Start token 2")).toBe(false); // one row's action doesn't block another's
      await fireEvent.press(button("Start token 2"));
      return answers;
    }

    it("keeps both rows busy, and refuses a second press on the first", async () => {
      await startBoth();
      for (const token of [1, 2]) {
        expect(isBusy(`Start token ${token}`)).toBe(true);
        expect(isDisabled(`Mark token ${token} as no-show`)).toBe(true);
        expect(isDisabled(`Remove token ${token}`)).toBe(true);
      }
      await fireEvent.press(button("Start token 1"));
      expect(api.callsTo("PATCH", "/queue/e1/status")).toHaveLength(1);
      expect(api.callsTo("PATCH", "/queue/e2/status")).toHaveLength(1);
    });

    it.each([
      { ends: "first", token: 1, other: 2 },
      { ends: "second", token: 2, other: 1 },
    ] as const)("frees only the $ends row when its action ends before the other's", async ({ ends, token, other }) => {
      const answers = await startBoth();
      await release(answers[ends], failed());
      await waitFor(() => expect(isBusy(`Start token ${token}`)).toBe(false));
      expect(isBusy(`Start token ${other}`)).toBe(true);
      expect(isDisabled(`Mark token ${other} as no-show`)).toBe(true);

      await release(answers[ends === "first" ? "second" : "first"], failed());
      await waitFor(() => expect(isBusy(`Start token ${other}`)).toBe(false));
    });

    it("keeps a row busy until its own refresh is in, though another row's action ends meanwhile", async () => {
      const refreshed = deferred();
      const answers = await startBoth();
      api.on("GET", "/queue/live", refreshed.reply);
      await release(answers.first, json({ entry: asha }));
      await screen.findByText("Token 1 started.");
      await release(answers.second, failed());
      await waitFor(() => expect(isBusy("Start token 2")).toBe(false));
      expect(isBusy("Start token 1")).toBe(true);
      expect(isBusy("Undo: Token 1 started.")).toBe(true);

      await release(refreshed, live([{ ...asha, status: "IN_PROGRESS" }, ravi]));
      await waitFor(() => expect(isBusy("Undo: Token 1 started.")).toBe(false));
      expect(isBusy("Complete token 1")).toBe(false);
    });

    // Only the newest read of the queue is shown, so the first row's own refresh is dropped here.
    it("keeps the first row busy until its new status shows, when both save and the second's refresh overtakes its own", async () => {
      const [own, newest] = [deferred(), deferred()];
      const answers = await startBoth();
      api.on("GET", "/queue/live", own.reply, newest.reply);
      await release(answers.first, json({ entry: asha }));
      await release(answers.second, json({ entry: ravi }));
      await waitFor(() => expect(api.callsTo("GET", "/queue/live")).toHaveLength(3));

      await release(own, live([{ ...asha, status: "IN_PROGRESS" }, ravi]));
      expect(isBusy("Start token 1")).toBe(true);
      expect(isBusy("Start token 2")).toBe(true);

      await release(newest, live([{ ...asha, status: "IN_PROGRESS" }, { ...ravi, status: "IN_PROGRESS" }]));
      await waitFor(() => expect(isBusy("Complete token 1")).toBe(false));
      expect(isBusy("Complete token 2")).toBe(false);
    });

    it("keeps a row busy after a switch to another location, whose own action ends", async () => {
      const [saving, hill] = [deferred(), deferred()];
      const meera = entry({ id: "h1", tokenNumber: 5, patientName: "Meera", locationId: HILL.id });
      const atHill = json({ location: HILL, queueDate: "2026-12-18", entries: [meera], missed: [], serverTime: SERVER_TIME });
      api.on("GET", "/queue/locations", json({ locations: [MAIN, HILL] }));
      api.on("GET", "/queue/live", live([asha]), atHill, live([asha]));
      api.on("PATCH", "/queue/e1/status", saving.reply);
      api.on("PATCH", "/queue/h1/status", hill.reply);
      await render(<OperatorQueueView />);
      await fireEvent.press(await screen.findByRole("button", { name: "Start token 1" }));
      await fireEvent.press(screen.getByRole("radio", { name: "Hill Road Clinic" }));
      await fireEvent.press(await screen.findByRole("button", { name: "Start token 5" }));
      await release(hill, failed());
      await waitFor(() => expect(isBusy("Start token 5")).toBe(false));

      await fireEvent.press(screen.getByRole("radio", { name: "Main Street Clinic" }));
      await screen.findByRole("button", { name: "Start token 1" });
      expect(isBusy("Start token 1")).toBe(true);
      await release(saving, json({ entry: asha }));
      await waitFor(() => expect(isBusy("Start token 1")).toBe(false));
    });

    describe("with an undo running", () => {
      /** Undo pressed for token 1's No-show, then Remove confirmed on token 2 (it offers no Undo of its own). */
      async function undoThenRemove() {
        const answers = { undo: deferred(), remove: deferred() };
        api.on("GET", "/queue/live", live([asha, ravi]), live([ravi]));
        api.on("PATCH", "/queue/e1/status", json({ entry: asha }), answers.undo.reply);
        api.on("PATCH", "/queue/e2/status", answers.remove.reply);
        await render(<OperatorQueueView />);
        await fireEvent.press(await screen.findByRole("button", { name: "Mark token 1 as no-show" }));
        await screen.findByRole("button", { name: UNDO });
        await waitFor(() => expect(isBusy(UNDO)).toBe(false));
        await fireEvent.press(button(UNDO));
        await fireEvent.press(button("Remove token 2"));
        await fireEvent.press(button("Confirm removing token 2"));
        return answers;
      }

      it("keeps Undo busy, and refuses a second press, until the undo ends", async () => {
        const answers = await undoThenRemove();
        expect(isBusy(UNDO)).toBe(true);
        await release(answers.remove, failed());
        await waitFor(() => expect(isBusy("Confirm removing token 2")).toBe(false));
        expect(isBusy(UNDO)).toBe(true);
        await fireEvent.press(button(UNDO));
        expect(api.callsTo("PATCH", "/queue/e1/status")).toHaveLength(2); // the No-show and one undo

        api.on("GET", "/queue/live", live([asha, ravi]));
        await release(answers.undo, json({ entry: asha }));
        await waitFor(() => expect(screen.queryByRole("button", { name: UNDO })).toBeNull());
        expect(isBusy("Start token 1")).toBe(false);
      });

      it("keeps Undo until its token is back, when a later refresh overtakes the undo's own", async () => {
        const [own, newest] = [deferred(), deferred()];
        const answers = await undoThenRemove();
        const reads = api.callsTo("GET", "/queue/live").length;
        api.on("GET", "/queue/live", own.reply, newest.reply);
        await release(answers.undo, json({ entry: asha }));
        await release(answers.remove, json({ entry: ravi }));
        await waitFor(() => expect(api.callsTo("GET", "/queue/live")).toHaveLength(reads + 2));
        await release(own, live([asha, ravi]));
        expect(isBusy(UNDO)).toBe(true);

        await release(newest, live([asha]));
        await waitFor(() => expect(screen.queryByRole("button", { name: UNDO })).toBeNull());
        expect(isBusy("Start token 1")).toBe(false);
      });

      it("keeps the other row busy when the undo ends first", async () => {
        const answers = await undoThenRemove();
        api.on("GET", "/queue/live", live([asha, ravi]));
        await release(answers.undo, json({ entry: asha }));
        await waitFor(() => expect(screen.queryByRole("button", { name: UNDO })).toBeNull());
        expect(isBusy("Start token 2")).toBe(true);
        expect(isDisabled("Remove token 2")).toBe(true);
        expect(isBusy("Start token 1")).toBe(false);
        await release(answers.remove, failed());
        await waitFor(() => expect(isBusy("Start token 2")).toBe(false));
      });
    });
  });
});

describe("walk-in intake", () => {
  const issuedEntry = (tokenNumber: number, positionAhead: number) =>
    json({ entry: entry({ id: `w${tokenNumber}`, tokenNumber, patientName: "Asha", positionAhead }) }, 201);

  it("keeps the form's controls in the panel's own keyboard focus order on Android (QM-201)", async () => {
    api.on("GET", "/auth/me", profile({ sms: true }));
    api.on("GET", "/queue/live", live([]));
    await render(<OperatorQueueView />);

    // Sorted with the painted panel around them, the narrow Male chip came before the Name field,
    // and the other chips after Issue token. (The alerts switch is covered below.)
    const controls = [
      await screen.findByLabelText("Name"),
      screen.getByRole("radio", { name: "Male" }),
      screen.getByRole("radio", { name: "Female" }),
      button("Issue token"),
    ];
    for (const control of controls) expect(boxesSortedWith(control)).toEqual([]);
  });

  // QM-212, QM-215: consent is asked for only when the API says walk-in alerts can be sent (SMS and
  // the desk code), in `alerts.walkIn`. An older API has only `sms`, and stores no walk-in consent.
  it.each([
    ["SMS isn't configured", profile({ sms: false, walkIn: false })],
    ["the profile can't be read", apiError(404, "NOT_FOUND", "No profile.")],
    ["only SMS is configured, not the desk code", profile({ sms: true, walkIn: false })],
    ["the API is older than QM-215", profile({ sms: true })],
  ])("hides the alerts switch when %s, keeping the form's focus order", async (_case, reply) => {
    api.on("GET", "/auth/me", reply);
    api.on("GET", "/queue/live", live([]));
    await render(<OperatorQueueView />);

    const controls = [
      await screen.findByLabelText("Name"),
      screen.getByRole("radio", { name: "Male" }),
      screen.getByRole("radio", { name: "Female" }),
      button("Issue token"),
    ];
    expect(screen.queryByRole("switch")).toBeNull();
    for (const control of controls) expect(boxesSortedWith(control)).toEqual([]); // QM-201
  });

  it("asks for consent when walk-in alerts can be sent, and sends it (QM-215)", async () => {
    api.on("GET", "/auth/me", profile({ sms: true, channel: "SMS", walkIn: true }));
    api.on("GET", "/queue/live", live([]), live([entry({ id: "w7", tokenNumber: 7, patientName: "Asha" })]));
    api.on("POST", "/queue/walk-in", issuedEntry(7, 0));
    await render(<OperatorQueueView />);

    const consent = await screen.findByRole("switch");
    expect(boxesSortedWith(consent)).toEqual([]); // QM-201
    await fireEvent.changeText(screen.getByLabelText("Name"), "Asha");
    await fireEvent.changeText(screen.getByLabelText("Phone number (optional)"), "9876543210");
    await fireEvent(consent, "valueChange", true);
    await fireEvent.press(button("Issue token"));
    expect(await screen.findByText("Token issued")).toBeTruthy();
    expect(api.call("POST", "/queue/walk-in").body).toMatchObject({ phoneNumber: "+919876543210", smsConsent: true });
  });

  // QM-222: the phone hint and the switch name the one channel alerts use, never "SMS and WhatsApp".
  it.each([
    ["SMS", { sms: true, channel: "SMS", walkIn: true } as const, "SMS"],
    ["no channel", { sms: true, walkIn: true }, "text message"],
  ])("names the alert channel (%s) on the walk-in phone hint and the switch", async (_case, alerts, name) => {
    api.on("GET", "/auth/me", profile(alerts));
    api.on("GET", "/queue/live", live([]));
    await render(<OperatorQueueView />);

    expect(await screen.findByText(`Needed only for turn alerts by ${name}. Indian numbers don't need +91.`)).toBeTruthy();
    expect(screen.getByRole("switch", { name: `Visitor agrees to turn alerts by ${name}` })).toBeTruthy();
    expect(screen.queryByText(/WhatsApp/)).toBeNull();
  });

  it("issues a token and shows it, with the form cleared", async () => {
    api.on("GET", "/queue/live", live([]), live([entry({ id: "w7", tokenNumber: 7, patientName: "Asha" })]));
    const issued = deferred();
    api.on("POST", "/queue/walk-in", issued.reply);
    await render(<OperatorQueueView />);

    await fireEvent.changeText(await screen.findByLabelText("Name"), "Asha");
    await fireEvent.changeText(screen.getByLabelText("Age (optional)"), "34");
    await fireEvent.press(screen.getByRole("radio", { name: "Female" }));
    await fireEvent.press(button("Issue token"));
    expect(button("Issuing token...").props.accessibilityState).toEqual({ disabled: true, busy: true });
    // A second press while the first is in flight issues no second token.
    await fireEvent.press(button("Issuing token..."));
    expect(api.callsTo("POST", "/queue/walk-in")).toHaveLength(1);

    const body = api.call("POST", "/queue/walk-in").body as Record<string, unknown>;
    expect(body).toMatchObject({ locationId: "loc-1", patientName: "Asha", age: 34, gender: "FEMALE", smsConsent: false });
    expect(body.idempotencyKey).toEqual(expect.any(String));

    issued.resolve(issuedEntry(7, 2));
    const card = await screen.findByText("Token issued");
    expect(card).toBeTruthy();
    expect(screen.getByText(/^Asha, 2 ahead\. Tell them their token number\.$/)).toBeTruthy();
    expect(announce).toHaveBeenCalledWith("Token 7 issued to Asha.");
    expect(screen.getByLabelText("Name").props.value).toBe("");
    expect(screen.getByLabelText("Age (optional)").props.value).toBe("");
  });

  it("refuses an empty form without calling the API", async () => {
    api.on("GET", "/queue/live", live([]));
    await render(<OperatorQueueView />);

    await fireEvent.press(await screen.findByRole("button", { name: "Issue token" }));
    expect(await screen.findByText("Enter the patient's name.")).toBeTruthy();
    expect(api.callsTo("POST", "/queue/walk-in")).toEqual([]);
  });

  it("shows a refused walk-in, and the network-error advice", async () => {
    api.on("GET", "/queue/live", live([]));
    api.on("POST", "/queue/walk-in", apiError(409, "QUEUE_CLOSED", "The queue is closed for today."), offline);
    await render(<OperatorQueueView />);

    await fireEvent.changeText(await screen.findByLabelText("Name"), "Asha");
    await fireEvent.press(button("Issue token"));
    expect(await screen.findByText("The queue is closed for today.")).toBeTruthy();

    await fireEvent.press(button("Issue token"));
    expect(
      await screen.findByText(
        "Network error while adding walk-in. Press Issue token again without changing the form: if the token was created, you'll get the same one.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Token issued")).toBeNull();
  });

  it("asks before giving a shared phone number a second token", async () => {
    api.on("GET", "/queue/live", live([]));
    api.on(
      "POST",
      "/queue/walk-in",
      apiError(409, "DUPLICATE_PHONE", "Duplicate phone.", { tokenNumber: 3 }),
      issuedEntry(8, 1),
    );
    await render(<OperatorQueueView />);

    await fireEvent.changeText(await screen.findByLabelText("Name"), "Asha");
    await fireEvent.changeText(screen.getByLabelText("Phone number (optional)"), "9876543210");
    await fireEvent.press(button("Issue token"));
    expect(await screen.findByText(/^Token 3 already has this phone number today\./)).toBeTruthy();

    await fireEvent.press(button("Issue another token"));
    expect(await screen.findByText("Token issued")).toBeTruthy();
    const first = api.call("POST", "/queue/walk-in", 0).body as Record<string, unknown>;
    const second = api.call("POST", "/queue/walk-in", 1).body as Record<string, unknown>;
    expect(first.allowDuplicatePhone).toBeUndefined();
    expect(second).toMatchObject({ allowDuplicatePhone: true, idempotencyKey: first.idempotencyKey });
  });

  it("confirms a token issued after a location switch with a note naming where (QM-156)", async () => {
    api.on("GET", "/queue/locations", json({ locations: [MAIN, HILL] }));
    api.on("GET", "/queue/live", live([]));
    const issued = deferred();
    api.on("POST", "/queue/walk-in", issued.reply);
    await render(<OperatorQueueView />);

    await fireEvent.changeText(await screen.findByLabelText("Name"), "Asha");
    await fireEvent.press(button("Issue token"));
    await fireEvent.press(screen.getByRole("radio", { name: "Hill Road Clinic" }));
    await waitFor(() => expect(api.call("GET", "/queue/live", -1).query).toBe("locationId=loc-2"));

    issued.resolve(issuedEntry(7, 0));
    const note = "Token 7 issued to Asha at Main Street Clinic.";
    expect(await screen.findByText(note)).toBeTruthy();
    expect(announce).toHaveBeenCalledWith(note);
    expect(screen.queryByText("Token issued")).toBeNull();

    await fireEvent.press(button(`Dismiss: ${note}`));
    expect(screen.queryByText(note)).toBeNull();
  });
});

// QM-215: a walk-in who agreed to alerts is texted only after reading back a code at the desk.
describe("walk-in desk code", () => {
  const START = "/queue/w7/phone/verify/start";
  const CHECK = "/queue/w7/phone/verify/check";
  const waiting = (phoneConfirmed?: boolean) => entry({ id: "w7", tokenNumber: 7, patientName: "Asha", phoneConfirmed });
  const accepted = () => json({ status: "CODE_SENT_IF_ALLOWED" }, 202);

  beforeEach(() => api.on("GET", "/auth/me", profile({ sms: true, channel: "SMS", walkIn: true })));

  it("sends a code from the row, takes it back, and shows the ticket gets alerts", async () => {
    api.on("GET", "/queue/live", live([waiting(false)]), live([waiting(true)]));
    api.on("POST", START, accepted());
    api.on("POST", CHECK, json({ entry: { id: "w7", phoneConfirmed: true } }));
    await render(<OperatorQueueView />);

    const send = await screen.findByRole("button", { name: "Send code for alerts, token 7" });
    expect(boxesSortedWith(send)).toEqual([]); // QM-201
    expect(screen.getByText(/Tell them they can ask the desk to stop alerts at any time\./)).toBeTruthy(); // QM-227
    await fireEvent.press(send);
    expect(await screen.findByText(/sent a 6-digit code to the visitor's phone if it can receive one/)).toBeTruthy();
    expect(screen.getByText("Resend code in 60 s")).toBeTruthy();
    expect(announce).toHaveBeenCalledWith(expect.stringContaining("sent a 6-digit code"));
    await fireEvent.changeText(screen.getByLabelText("Code for token 7"), "123456");
    await fireEvent.press(button("Confirm code, token 7"));

    expect(await screen.findByText("Walk-in, alerts on")).toBeTruthy();
    expect(api.call("POST", CHECK).body).toEqual({ code: "123456" });
    expect(screen.queryByLabelText("Code for token 7")).toBeNull();
    expect(announce).toHaveBeenCalledWith("Phone confirmed for token 7. They'll get turn alerts.");
  });

  it("offers no code while the clinic isn't approved, when none can be sent", async () => {
    api.on("GET", "/auth/me", json({
      user: { id: "op-1", name: "Desk", email: "desk@example.test", role: "OPERATOR", phone: null, organizationId: null, organizationName: null, organizationReviewStatus: "PENDING" },
      alerts: { sms: true, channel: "SMS", walkIn: true },
    }));
    api.on("GET", "/queue/live", live([waiting(false)]));
    await render(<OperatorQueueView />);
    expect(await screen.findByRole("switch", { name: /Text alerts start once your clinic is approved/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Send code/ })).toBeNull();
  });

  it("shows a wrong code beside the field", async () => {
    api.on("GET", "/queue/live", live([waiting(false)]));
    api.on("POST", START, accepted());
    api.on("POST", CHECK, apiError(400, "PHONE_CODE_INCORRECT", "That code isn't right. Check it and try again."));
    await render(<OperatorQueueView />);

    await fireEvent.press(await screen.findByRole("button", { name: "Send code for alerts, token 7" }));
    await fireEvent.changeText(await screen.findByLabelText("Code for token 7"), "000000");
    await fireEvent.press(button("Confirm code, token 7"));
    expect(await screen.findByText("That code isn't right. Check it and try again.")).toBeTruthy();
  });

  it("offers the code on the issued card, not twice", async () => {
    api.on("GET", "/queue/live", live([]), live([waiting(false)]));
    api.on("POST", "/queue/walk-in", json({ entry: waiting() }, 201));
    await render(<OperatorQueueView />);

    await fireEvent.changeText(await screen.findByLabelText("Name"), "Asha");
    await fireEvent.press(button("Issue token"));
    expect(await screen.findByText("Token issued")).toBeTruthy();
    expect(await screen.findAllByRole("button", { name: "Send code for alerts, token 7" })).toHaveLength(1);
  });

  it.each([
    ["agreed to no alerts", [entry({ id: "w7", tokenNumber: 7 })]],
    ["is confirmed", [entry({ id: "w7", tokenNumber: 7, phoneConfirmed: true })]],
    ["was called", [entry({ id: "w7", tokenNumber: 7, phoneConfirmed: false, status: "IN_PROGRESS" })]],
  ] as Array<[string, QueueEntryDto[]]>)("offers no code for a walk-in who %s", async (_case, entries) => {
    api.on("GET", "/queue/live", live(entries));
    await render(<OperatorQueueView />);
    await screen.findByRole("button", { name: "Mark token 7 as no-show" });
    expect(screen.queryByRole("button", { name: /Send code/ })).toBeNull();
  });

  // Focus moves on from a control that goes, but never away from a field being typed in: there the
  // desk's single-key shortcuts would act on the rest of the word.
  describe("keyboard focus on the web", () => {
    const os = Platform.OS;
    const page = globalThis as { document?: unknown };
    const hadDocument = page.document;
    const focusOn = (activeElement: unknown) => {
      page.document = { activeElement, addEventListener: () => undefined, removeEventListener: () => undefined };
    };
    const NOTHING = { tagName: "BODY" };
    const NAME_FIELD = { tagName: "INPUT", type: "text" };
    beforeEach(() => {
      Platform.OS = "web";
      focusOn(NOTHING);
      focusLog.length = 0;
    });
    afterEach(() => {
      Platform.OS = os;
      page.document = hadDocument;
    });

    it.each([
      ["idle", NOTHING, true],
      ["typing elsewhere", NAME_FIELD, false],
    ])("after Send code and Confirm code, with the operator %s", async (_case, active, moves) => {
      api.on("GET", "/queue/live", live([waiting(false)]), live([waiting(true)]));
      const sent = deferred();
      const checked = deferred();
      api.on("POST", START, sent.reply);
      api.on("POST", CHECK, checked.reply);
      await render(<OperatorQueueView />);

      await fireEvent.press(await screen.findByRole("button", { name: "Send code for alerts, token 7" }));
      focusOn(active);
      await act(async () => sent.resolve(accepted()));
      expect(await screen.findByLabelText("Code for token 7")).toBeTruthy();
      expect(focusLog).toEqual(moves ? ["Code for token 7"] : []);

      focusOn(NOTHING);
      await fireEvent.changeText(screen.getByLabelText("Code for token 7"), "123456");
      await fireEvent.press(button("Confirm code, token 7"));
      focusOn(active);
      await act(async () => checked.resolve(json({ entry: { id: "w7", phoneConfirmed: true } })));
      expect(await screen.findByText("Walk-in, alerts on")).toBeTruthy();
      expect(focusLog).toEqual(moves ? ["Code for token 7", "Start token 7"] : []);
    });

    it("goes to the form for the next walk-in after a code confirmed on the issued card", async () => {
      api.on("GET", "/queue/live", live([]), live([waiting(false)]), live([waiting(true)]));
      api.on("POST", "/queue/walk-in", json({ entry: waiting() }, 201));
      api.on("POST", START, accepted());
      api.on("POST", CHECK, json({ entry: { id: "w7", phoneConfirmed: true } }));
      await render(<OperatorQueueView />);
      await fireEvent.changeText(await screen.findByLabelText("Name"), "Asha");
      await fireEvent.press(button("Issue token"));
      await fireEvent.press(await screen.findByRole("button", { name: "Send code for alerts, token 7" }));
      await fireEvent.changeText(await screen.findByLabelText("Code for token 7"), "123456");
      focusLog.length = 0;
      await fireEvent.press(button("Confirm code, token 7"));
      await waitFor(() => expect(focusLog).toEqual(["Name"]));
    });

    it("doesn't take focus again when that row's Start comes back later", async () => {
      const started = { ...waiting(true), status: "IN_PROGRESS" as const };
      api.on("GET", "/queue/live", live([waiting(false)]), live([waiting(true)]), live([started]), live([waiting(true)]));
      api.on("POST", START, accepted());
      api.on("POST", CHECK, json({ entry: { id: "w7", phoneConfirmed: true } }));
      await render(<OperatorQueueView />);
      await fireEvent.press(await screen.findByRole("button", { name: "Send code for alerts, token 7" }));
      await fireEvent.changeText(await screen.findByLabelText("Code for token 7"), "123456");
      await fireEvent.press(button("Confirm code, token 7"));
      await waitFor(() => expect(focusLog).toEqual(["Code for token 7", "Start token 7"]));

      await fireEvent.press(button("Refresh"));
      expect(await screen.findByRole("button", { name: "Complete token 7" })).toBeTruthy();
      await fireEvent.press(button("Refresh"));
      expect(await screen.findByRole("button", { name: "Start token 7" })).toBeTruthy();
      expect(focusLog).toHaveLength(2);
    });
  });
});

// QM-227: a walk-in has no ticket of their own to turn alerts off on, so they ask the desk.
describe("turning a walk-in's alerts off", () => {
  const OFF = "/queue/w7/alerts/off";
  const walkIn = (phoneConfirmed?: boolean, status: QueueEntryDto["status"] = "WAITING") =>
    entry({ id: "w7", tokenNumber: 7, patientName: "Asha", phoneConfirmed, status });
  const done = () => json({ entry: { id: "w7", smsConsent: false } });
  const ASK = "Turn off alerts for token 7";
  const CONFIRM = "Turn off alerts for token 7, confirm";
  const KEEP = "Keep alerts for token 7";

  beforeEach(() => api.on("GET", "/auth/me", profile({ sms: true, channel: "SMS", walkIn: true })));

  it("asks, shows it is working, then takes the control and 'alerts on' away", async () => {
    api.on("GET", "/queue/live", live([walkIn(true)]), live([walkIn()]));
    const answer = deferred();
    api.on("POST", OFF, answer.reply);
    await render(<OperatorQueueView />);

    expect(await screen.findByText("Walk-in, alerts on")).toBeTruthy();
    expect(boxesSortedWith(button(ASK))).toEqual([]); // QM-201
    await fireEvent.press(button(ASK));
    expect(screen.getByText(/^Turn off alerts for token 7\?/)).toBeTruthy();
    expect(api.callsTo("POST", OFF)).toHaveLength(0);
    await fireEvent.press(button(CONFIRM));
    expect(screen.getByText("Turning off...")).toBeTruthy();

    await act(async () => answer.resolve(done()));
    await waitFor(() => expect(screen.queryByRole("button", { name: ASK })).toBeNull());
    expect(screen.queryByRole("button", { name: CONFIRM })).toBeNull();
    expect(screen.getByText("Walk-in")).toBeTruthy();
    expect(announce).toHaveBeenCalledWith("Turn alerts are off for token 7.");
    expect(api.call("POST", OFF).body).toBeUndefined();
  });

  it("shows a failure in the question, as an alert, and keeps it open", async () => {
    api.on("GET", "/queue/live", live([walkIn(true)]));
    api.on("POST", OFF, offline);
    await render(<OperatorQueueView />);
    await fireEvent.press(await screen.findByRole("button", { name: ASK }));
    await fireEvent.press(button(CONFIRM));
    const error = await screen.findByText("No connection. Check your internet and try again.");
    expect(error.props.accessibilityRole).toBe("alert");
    expect(button(CONFIRM).props.accessibilityState).toMatchObject({ disabled: false });
    await fireEvent.press(button(KEEP));
    expect(screen.queryByRole("button", { name: CONFIRM })).toBeNull();
    expect(button(ASK)).toBeTruthy();
  });

  it.each([
    ["agreed and hasn't confirmed", walkIn(false), true],
    ["confirmed and was called", walkIn(true, "IN_PROGRESS"), true],
    ["agreed to no alerts", walkIn(), false],
  ] as Array<[string, QueueEntryDto, boolean]>)("offers it for a walk-in who %s: %#", async (_case, row, offered) => {
    api.on("GET", "/queue/live", live([row]));
    await render(<OperatorQueueView />);
    await screen.findByRole("button", { name: "Mark token 7 as no-show" });
    expect(screen.queryAllByRole("button", { name: ASK })).toHaveLength(offered ? 1 : 0);
  });

  it("still offers it when alerts can't be turned on any more: withdrawing always works", async () => {
    api.on("GET", "/auth/me", profile({ sms: false, walkIn: false }));
    api.on("GET", "/queue/live", live([walkIn(true)]));
    await render(<OperatorQueueView />);
    expect(await screen.findByRole("button", { name: ASK })).toBeTruthy();
  });

  describe("keyboard focus", () => {
    const os = Platform.OS;
    const page = globalThis as { document?: unknown };
    const hadDocument = page.document;
    const focusOn = (activeElement: unknown) => {
      page.document = { activeElement, addEventListener: () => undefined, removeEventListener: () => undefined };
    };
    const NOTHING = { tagName: "BODY" };
    const NAME_FIELD = { tagName: "INPUT", type: "text" };
    beforeEach(() => {
      focusLog.length = 0;
    });
    afterEach(() => {
      Platform.OS = os;
      page.document = hadDocument;
    });

    it.each([
      ["a waiting row's Start", walkIn(true), NOTHING, ["Start token 7"]],
      ["a called row's Complete", walkIn(true, "IN_PROGRESS"), NOTHING, ["Complete token 7"]],
      ["nowhere while typing", walkIn(true), NAME_FIELD, []],
    ] as Array<[string, QueueEntryDto, unknown, string[]]>)("on the web, goes to %s", async (_case, row, active, focused) => {
      Platform.OS = "web";
      focusOn(NOTHING);
      api.on("GET", "/queue/live", live([row]), live([{ ...row, phoneConfirmed: undefined }]));
      const answer = deferred();
      api.on("POST", OFF, answer.reply);
      await render(<OperatorQueueView />);
      await fireEvent.press(await screen.findByRole("button", { name: ASK }));
      await fireEvent.press(button(CONFIRM));
      focusOn(active);
      await act(async () => answer.resolve(done()));
      await waitFor(() => expect(screen.queryByRole("button", { name: ASK })).toBeNull());
      await waitFor(() => expect(focusLog).toEqual(focused));
    });

    // The browser drops focus from a button while it is disabled, so a failure must give it back.
    it("on the web, goes back to the confirm button when it fails, and to Refresh when the ticket is gone", async () => {
      Platform.OS = "web";
      focusOn(NOTHING);
      api.on("GET", "/queue/live", live([walkIn(true)]), live([]));
      api.on("POST", OFF, offline, apiError(404, "ENTRY_NOT_FOUND", "Not found."));
      await render(<OperatorQueueView />);
      await fireEvent.press(await screen.findByRole("button", { name: ASK }));
      await fireEvent.press(button(CONFIRM));
      await waitFor(() => expect(focusLog).toEqual([CONFIRM]));
      await fireEvent.press(button(CONFIRM));
      expect(await screen.findByText("Not found.")).toBeTruthy();
      await waitFor(() => expect(focusLog).toEqual([CONFIRM, "Refresh"]));
    });

    it("on the web, goes back to the button that asked after Keep", async () => {
      Platform.OS = "web";
      focusOn(NOTHING);
      api.on("GET", "/queue/live", live([walkIn(true)]));
      await render(<OperatorQueueView />);
      await fireEvent.press(await screen.findByRole("button", { name: ASK }));
      await fireEvent.press(button(KEEP));
      await waitFor(() => expect(focusLog).toEqual([ASK]));
    });

    it("on the web, Esc keeps alerts and goes back to the button that asked, but does nothing while turning off", async () => {
      Platform.OS = "web";
      const keys: Array<(e: object) => void> = [];
      const press = (key: string) => act(async () => keys.forEach((k) => k({ key, target: NOTHING, preventDefault: () => undefined })));
      page.document = {
        activeElement: NOTHING,
        addEventListener: (type: string, listener: (e: object) => void) => type === "keydown" && keys.push(listener),
        removeEventListener: () => undefined,
      };
      api.on("GET", "/queue/live", live([walkIn(true)]), live([walkIn()]));
      const answer = deferred();
      api.on("POST", OFF, answer.reply);
      await render(<OperatorQueueView />);
      await fireEvent.press(await screen.findByRole("button", { name: ASK }));
      await press("Escape");
      expect(screen.queryByRole("button", { name: CONFIRM })).toBeNull();
      expect(focusLog).toEqual([ASK]);

      focusLog.length = 0;
      await fireEvent(button(ASK), "focus"); // the browser reports the focus just given
      await fireEvent.press(button(ASK));
      await fireEvent.press(button(CONFIRM));
      await press("Escape");
      expect(screen.getByText("Turning off...")).toBeTruthy();
      expect(focusLog).toEqual([]);
      await act(async () => answer.resolve(done()));
      await waitFor(() => expect(focusLog).toEqual(["Start token 7"]));
    });

    it("on Android, keeps focus on the confirm button while it works and after it fails", async () => {
      Platform.OS = "android";
      api.on("GET", "/queue/live", live([walkIn(true)]));
      const answer = deferred();
      api.on("POST", OFF, answer.reply);
      await render(<OperatorQueueView />);
      await fireEvent.press(await screen.findByRole("button", { name: ASK }));
      await fireEvent(button(CONFIRM), "focus");
      await fireEvent.press(button(CONFIRM));
      expect(keyboardFocus()).toBe(CONFIRM);
      await act(async () => answer.resolve(apiError(500, "INTERNAL", "Broken.")));
      await waitFor(() => expect(button(CONFIRM).props.accessibilityState).toEqual({ disabled: false, busy: false }));
      expect(keyboardFocus()).toBe(CONFIRM);
      expect(button(CONFIRM).props.hasTVPreferredFocus).toBe(false); // nothing left waiting to take focus
    });

    it("on Android, stays put when the operator touches the screen while it is turning off", async () => {
      Platform.OS = "android";
      api.on("GET", "/queue/live", live([walkIn(true)]), live([walkIn()]));
      const answer = deferred();
      api.on("POST", OFF, answer.reply);
      await render(<OperatorQueueView />);
      await fireEvent.press(await screen.findByRole("button", { name: ASK }));
      await fireEvent(button(CONFIRM), "focus");
      await fireEvent.press(button(CONFIRM));
      await fireEvent(button("Refresh"), "touchStart");
      await act(async () => answer.resolve(done()));
      await waitFor(() => expect(screen.queryByRole("button", { name: ASK })).toBeNull());
      expect(flatStyle(button("Start token 7")).outlineWidth).not.toBe(2);
    });

    it.each([
      ["moves to the row after a key press", true],
      ["stays put after a tap", false],
    ])("on Android, %s", async (_case, keyed) => {
      Platform.OS = "android";
      api.on("GET", "/queue/live", live([walkIn(true)]), live([walkIn()]));
      api.on("POST", OFF, done());
      await render(<OperatorQueueView />);
      await fireEvent.press(await screen.findByRole("button", { name: ASK }));
      if (keyed) await fireEvent(button(CONFIRM), "focus");
      await fireEvent.press(button(CONFIRM));
      await waitFor(() => expect(screen.queryByRole("button", { name: ASK })).toBeNull());
      const ring = () => flatStyle(button("Start token 7")).outlineWidth === 2;
      if (keyed) await waitFor(() => expect(ring()).toBe(true));
      else expect(ring()).toBe(false);
    });
  });
});
