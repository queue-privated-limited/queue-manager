/**
 * Screen tests for the visitor's queue: joining, their place in line and leaving (QM-184), rendered
 * with React Native Testing Library against a fake API (src/test/fakeApi.ts): no request leaves
 * the test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { ACTIVE_TICKET_LIMIT_MESSAGE, type QueueEntryDto, type ServiceLocationDto } from "@qm/shared";
import { apiError, createFakeApi, deferred, json, offline, type FakeApi } from "../test/fakeApi";
import { boxesSortedWith } from "../test/nativeFocusGroup";
import { QueueUserView } from "./QueueUserView";

const BASE_URL = "https://api.test/api/v1";

// One stable user and authFetch, as AuthProvider gives: the screen's loads depend on their identity.
const auth = vi.hoisted(() => {
  const state = {
    api: null as unknown as { fetch: (path: string, init?: object) => Promise<Response> },
    user: { id: "user-1", email: "visitor@example.test", role: "USER" },
  };
  const fetch = (path: string, init?: object) => state.api.fetch(path, init);
  return { state, fetch, value: { user: state.user, authFetch: fetch } };
});
vi.mock("../auth/AuthContext", () => ({ API_BASE_URL: "https://api.test/api/v1", useAuth: () => auth.value }));
vi.mock("../api/client", () => ({ apiFetch: auth.fetch }));
// The live stream is the network too. The stand-in keeps the screen's refresh callback, so a test
// can deliver a queue update as the stream would.
type Refresh = (refresh: { cause: "resync" }) => Promise<void> | void;
const liveSync = vi.hoisted(() => ({ onRefresh: null as null | Refresh }));
vi.mock("./useQueueLiveSync", () => ({
  useQueueLiveSync: (options: { onRefresh: Refresh }) => {
    liveSync.onRefresh = options.onRefresh;
    return "live";
  },
}));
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

// Each test's tickets get their own ids: the screen keeps each ticket's first place in line.
let ticketSeq = 0;
function ticket(overrides: Partial<QueueEntryDto> = {}): QueueEntryDto {
  ticketSeq += 1;
  return {
    id: `t${ticketSeq}`,
    locationId: MAIN.id,
    locationName: MAIN.name,
    patientName: "Visitor",
    tokenNumber: 4,
    queueDate: "2026-12-18",
    entryType: "ONLINE",
    status: "WAITING",
    positionAhead: 3,
    smsConsent: false,
    createdAt: "2026-12-18T04:00:00.000Z",
    updatedAt: "2026-12-18T04:00:00.000Z",
    ...overrides,
  };
}

const mine = (entries: QueueEntryDto[]) => json({ entries });
// QM-212: GET /auth/me says whether SMS alerts can be turned on; `alerts` is absent from an older API.
const profile = (alerts?: { sms: boolean; channel?: "SMS" | "WHATSAPP" }) =>
  json({
    user: { id: "user-1", name: "Visitor", email: "visitor@example.test", role: "USER", phone: "+919876543210", organizationId: null, organizationName: null },
    ...(alerts ? { alerts } : {}),
  });
const clinics = (locations: ServiceLocationDto[]) => json({ locations, hasMore: false, nextCursor: null });

let api: FakeApi;

beforeEach(() => {
  api = createFakeApi(BASE_URL);
  auth.state.api = api;
  api.on("GET", "/queue/my", mine([]));
  api.on("GET", "/locations", clinics([MAIN, HILL]));
  api.on("GET", "/auth/me", profile({ sms: true, channel: "SMS" }));
});

afterEach(() => {
  expect(api.unrouted).toEqual([]);
  expect(api.contractErrors).toEqual([]);
  vi.restoreAllMocks();
});

const button = (name: string) => screen.getByRole("button", { name });

describe("visitor queue", () => {
  it("shows loading until the visitor's tickets arrive, then while clinics load", async () => {
    const my = deferred();
    const list = deferred();
    api.on("GET", "/queue/my", my.reply);
    api.on("GET", "/locations", list.reply);
    await render(<QueueUserView />);
    expect(screen.getByText("Loading your queue...")).toBeTruthy();

    my.resolve(mine([]));
    expect(await screen.findByText("Loading clinics...")).toBeTruthy();

    list.resolve(clinics([MAIN]));
    expect(await screen.findByRole("button", { name: "Join queue at Main Street Clinic" })).toBeTruthy();
    expect(api.call("GET", "/locations").query).toBe("openOnly=true");
  });

  it("lists open clinics to join", async () => {
    await render(<QueueUserView />);
    expect(await screen.findByRole("header", { name: "Join a queue" })).toBeTruthy();
    expect(screen.getByText("Main Street Clinic")).toBeTruthy();
    expect(screen.getByText("2 Hill Road")).toBeTruthy();
    expect(button("Join queue at Main Street Clinic")).toBeTruthy();
    expect(button("Join queue at Hill Road Clinic")).toBeTruthy();
  });

  it("joins a queue and shows the ticket with the visitor's place in line", async () => {
    const joined = deferred();
    api.on("POST", "/queue/join", joined.reply);
    api.on("GET", "/queue/my", mine([]), mine([ticket({ tokenNumber: 4, positionAhead: 3 })]));
    await render(<QueueUserView />);

    // Turn alerts are off until the visitor turns them on for this join.
    await fireEvent(await screen.findByRole("switch"), "valueChange", true);
    await fireEvent.press(screen.getByRole("button", { name: "Join queue at Main Street Clinic" }));
    expect(screen.getByText("Joining...")).toBeTruthy();
    // A second press while the first is in flight sends no second join.
    await fireEvent.press(button("Join queue at Main Street Clinic"));
    expect(api.callsTo("POST", "/queue/join")).toHaveLength(1);
    const body = api.call("POST", "/queue/join").body as Record<string, unknown>;
    expect(body).toMatchObject({ locationId: "loc-1", smsConsent: true });
    expect(body.idempotencyKey).toEqual(expect.any(String));

    joined.resolve(json({ entry: ticket() }, 201));
    expect(await screen.findByLabelText("3 people ahead of you")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Main Street Clinic" })).toBeTruthy();
    expect(screen.getByText("Waiting")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Other open queues" })).toBeTruthy();
    // Joining where the visitor already holds a ticket can only fail, so it isn't offered.
    expect(screen.queryByRole("button", { name: "Join queue at Main Street Clinic" })).toBeNull();
    expect(button("Join queue at Hill Road Clinic")).toBeTruthy();
  });

  // QM-212: consent can't be given while no SMS provider is configured.
  it.each([
    ["SMS isn't configured", profile({ sms: false })],
    ["the API predates alerts", profile()],
    ["the profile can't be read", apiError(500, "INTERNAL", "Boom.")],
  ])("hides the alerts switch when %s, and joins without consent", async (_case, reply) => {
    api.on("GET", "/auth/me", reply);
    api.on("POST", "/queue/join", json({ entry: ticket() }, 201));
    await render(<QueueUserView />);
    await fireEvent.press(await screen.findByRole("button", { name: "Join queue at Main Street Clinic" }));
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("Text me when my turn is near")).toBeNull();
    await waitFor(() => expect(api.callsTo("POST", "/queue/join")).toHaveLength(1));
    expect(api.call("POST", "/queue/join").body).toMatchObject({ smsConsent: false });
  });

  it("shows the alerts switch once SMS is configured", async () => {
    await render(<QueueUserView />);
    expect(await screen.findByRole("switch")).toBeTruthy();
    expect(api.callsTo("GET", "/auth/me")).toHaveLength(1);
  });

  // QM-222: launch sends one SMS per alert; the copy and the switches' labels say so.
  it.each([
    ["SMS", { sms: true, channel: "SMS" } as const, "SMS", "an SMS"],
    ["no channel, from an older API", { sms: true }, "text message", "a text message"],
  ])("names the alert channel (%s) on the switches, their notes and the ticket", async (_case, alerts, name, message) => {
    api.on("GET", "/auth/me", profile(alerts));
    api.on("GET", "/queue/my", mine([ticket({ smsConsent: true })]));
    api.on("GET", "/locations", clinics([HILL]));
    await render(<QueueUserView />);

    const join = await screen.findByRole("switch", { name: `Text me when my turn is near, at Hill Road Clinic, by ${name}` });
    expect(join.props.accessibilityHint).toBe(`By ${name} to the phone number on your profile, for the next queue you join`);
    expect(screen.getByText(`By ${name} to the phone number on your profile, for the next queue you join`)).toBeTruthy();
    const own = screen.getByRole("switch", { name: `Text me when my turn is near at Main Street Clinic, token 4, by ${name}` });
    expect(own.props.accessibilityHint).toBe(`By ${name} to the phone number on your profile, for this visit`);
    expect(screen.getByText(`By ${name} to the phone number on your profile, for this visit`)).toBeTruthy();
    expect(screen.getByText(`We'll send ${message} when your turn is near, and again when you're called.`)).toBeTruthy();
    expect(screen.queryByText(/WhatsApp/)).toBeNull();
  });

  it("shows the visitor's place as it changes, and when they are called", async () => {
    const t = ticket({ positionAhead: 1 });
    api.on(
      "GET",
      "/queue/my",
      mine([t]),
      mine([{ ...t, positionAhead: 0, status: "NOTIFIED" }]),
      mine([{ ...t, positionAhead: 0, status: "IN_PROGRESS" }]),
    );
    api.on("GET", "/locations", clinics([HILL]));
    await render(<QueueUserView />);
    expect(await screen.findByLabelText("1 person ahead of you")).toBeTruthy();

    await liveUpdate();
    expect(await screen.findByLabelText("0 people ahead of you")).toBeTruthy();
    expect(screen.getByText("Turn is near")).toBeTruthy();

    await liveUpdate();
    expect(await screen.findByLabelText(`It's your turn. Token ${t.tokenNumber}. Go to the counter now.`)).toBeTruthy();
  });

  it("shows a refused join beside the clinic when the visitor holds the most tickets", async () => {
    api.on("POST", "/queue/join", apiError(409, "ACTIVE_TICKET_LIMIT", "Limit reached."));
    await render(<QueueUserView />);

    await fireEvent.press(await screen.findByRole("button", { name: "Join queue at Hill Road Clinic" }));
    expect(await screen.findByText(ACTIVE_TICKET_LIMIT_MESSAGE)).toBeTruthy();
  });

  it("shows any other refused join, and a join lost to the network, at the top", async () => {
    api.on("POST", "/queue/join", apiError(409, "QUEUE_CLOSED", "This queue has closed for today."), offline);
    await render(<QueueUserView />);

    await fireEvent.press(await screen.findByRole("button", { name: "Join queue at Main Street Clinic" }));
    expect(await screen.findByText("This queue has closed for today.")).toBeTruthy();

    await fireEvent.press(button("Join queue at Main Street Clinic"));
    expect(await screen.findByText("No connection. Check your internet and try joining again.")).toBeTruthy();
  });

  // QM-214: alerts need a verified phone; the refusal offers the Profile tab, where it is verified.
  it("offers Profile when a join with alerts is refused for an unverified phone", async () => {
    const message = "Verify your phone on the Profile tab to get text alerts, or join without them.";
    api.on("POST", "/queue/join", apiError(400, "PHONE_NOT_VERIFIED", message));
    const onOpenProfile = vi.fn();
    await render(<QueueUserView onOpenProfile={onOpenProfile} />);

    await fireEvent.press(await screen.findByRole("button", { name: "Join queue at Main Street Clinic" }));
    expect(await screen.findByText(message)).toBeTruthy();
    await fireEvent.press(button("Go to Profile"));
    expect(onOpenProfile).toHaveBeenCalledTimes(1);
  });

  it("asks before leaving, and leaves", async () => {
    const t = ticket({ tokenNumber: 9 });
    api.on("GET", "/queue/my", mine([t]), mine([{ ...t, status: "CANCELLED", positionAhead: 0 }]));
    api.on("POST", `/queue/${t.id}/cancel`, json({ entry: { ...t, status: "CANCELLED" } }));
    await render(<QueueUserView />);
    const leave = "Leave queue at Main Street Clinic, token 9";

    await fireEvent.press(await screen.findByRole("button", { name: leave }));
    expect(screen.getByText("Leave the queue? You'll lose token 9 and your place in line.")).toBeTruthy();
    await fireEvent.press(button("Stay in the queue at Main Street Clinic, token 9"));
    expect(screen.queryByText(/^Leave the queue\?/)).toBeNull();
    expect(api.callsTo("POST", `/queue/${t.id}/cancel`)).toEqual([]);

    await fireEvent.press(button(leave));
    await fireEvent.press(button(leave));
    expect(await screen.findByRole("header", { name: "Join a queue" })).toBeTruthy();
    expect(screen.queryByLabelText(/ahead of you$/)).toBeNull();
    expect(api.callsTo("POST", `/queue/${t.id}/cancel`)).toHaveLength(1);
  });

  it("keeps the ticket card's buttons in the card's own keyboard focus order on Android (QM-201)", async () => {
    const t = ticket({ tokenNumber: 4 });
    api.on("GET", "/queue/my", mine([t]));
    await render(<QueueUserView />);
    const leave = "Leave queue at Main Street Clinic, token 4";

    // Sorted with the painted card around it, Leave queue came before the ring and Tab skipped it.
    expect(boxesSortedWith(await screen.findByRole("button", { name: leave }))).toEqual([]);
    await fireEvent.press(button(leave));
    expect(boxesSortedWith(button(leave))).toEqual([]);
    expect(boxesSortedWith(button("Stay in the queue at Main Street Clinic, token 4"))).toEqual([]);
  });

  // QM-75: alerts can be turned off, and back on, on the ticket itself.
  describe("the ticket's alerts switch", () => {
    const ticketSwitch = (token: number) =>
      screen.getByRole("switch", { name: `Text me when my turn is near at Main Street Clinic, token ${token}, by SMS` });

    it("turns alerts off and back on for this ticket", async () => {
      const t = ticket({ tokenNumber: 6, smsConsent: true });
      // Each change is followed by a re-read of the tickets, which shows it stored.
      api.on("GET", "/queue/my", mine([t]), mine([{ ...t, smsConsent: false }]), mine([{ ...t, smsConsent: true }]));
      api.on("GET", "/locations", clinics([]));
      api.on(
        "PATCH",
        `/queue/${t.id}/alerts`,
        json({ entry: { id: t.id, smsConsent: false } }),
        json({ entry: { id: t.id, smsConsent: true } }),
      );
      await render(<QueueUserView />);
      await screen.findByLabelText("3 people ahead of you");
      await waitFor(() => expect(ticketSwitch(6).props.value).toBe(true));

      await fireEvent(ticketSwitch(6), "valueChange", false);
      expect(api.call("PATCH", `/queue/${t.id}/alerts`).body).toEqual({ smsConsent: false });
      await waitFor(() => expect(ticketSwitch(6).props.value).toBe(false));
      expect(screen.getByText("Turn alerts are off for this visit. Keep this screen open to watch your place.")).toBeTruthy();

      await fireEvent(ticketSwitch(6), "valueChange", true);
      await waitFor(() => expect(ticketSwitch(6).props.value).toBe(true));
      expect(api.callsTo("PATCH", `/queue/${t.id}/alerts`).map((c) => c.body)).toEqual([
        { smsConsent: false },
        { smsConsent: true },
      ]);
    });

    it("goes back and says why beside the switch when the change fails", async () => {
      const t = ticket({ tokenNumber: 7, smsConsent: true });
      api.on("GET", "/queue/my", mine([t]));
      api.on("GET", "/locations", clinics([]));
      api.on("PATCH", `/queue/${t.id}/alerts`, apiError(409, "ENTRY_NOT_ACTIVE", "This visit has ended."), offline);
      await render(<QueueUserView />);
      await screen.findByLabelText("3 people ahead of you");

      await fireEvent(ticketSwitch(7), "valueChange", false);
      expect(await screen.findByText("This visit has ended.")).toBeTruthy();
      expect(ticketSwitch(7).props.value).toBe(true);

      await fireEvent(ticketSwitch(7), "valueChange", false);
      expect(await screen.findByText("No connection. Check your internet and try again.")).toBeTruthy();
      expect(screen.queryByText("This visit has ended.")).toBeNull();
      expect(ticketSwitch(7).props.value).toBe(true);
    });

    // QM-223: turning alerts on needs a verified phone, verified on the Profile tab: offer it.
    it("offers Profile beside the switch when turning alerts on is refused for an unverified phone", async () => {
      const t = ticket({ tokenNumber: 8, smsConsent: false });
      const message = "Verify your phone on the Profile tab to get text alerts.";
      api.on("GET", "/queue/my", mine([t]));
      api.on("GET", "/locations", clinics([]));
      api.on("PATCH", `/queue/${t.id}/alerts`, apiError(409, "PHONE_NOT_VERIFIED", message));
      const onOpenProfile = vi.fn();
      await render(<QueueUserView onOpenProfile={onOpenProfile} />);
      await screen.findByLabelText("3 people ahead of you");

      await fireEvent(ticketSwitch(8), "valueChange", true);
      expect(await screen.findByText(message)).toBeTruthy();
      expect(ticketSwitch(8).props.value).toBe(false);
      await fireEvent.press(button("Go to Profile"));
      expect(onOpenProfile).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["SMS isn't configured", profile({ sms: false })],
      ["the API predates alerts", profile()],
    ])("isn't shown when %s and the ticket has no consent", async (_case, reply) => {
      api.on("GET", "/auth/me", reply);
      api.on("GET", "/queue/my", mine([ticket({ smsConsent: false })]));
      api.on("GET", "/locations", clinics([]));
      await render(<QueueUserView />);
      await screen.findByLabelText("3 people ahead of you");
      await waitFor(() => expect(api.callsTo("GET", "/auth/me")).toHaveLength(1));
      expect(screen.queryByRole("switch")).toBeNull();
    });

    // Security review: consent stored before QM-212 can still be withdrawn when SMS isn't configured.
    it("is shown while the ticket holds consent even when SMS isn't configured, so it can be turned off", async () => {
      api.on("GET", "/auth/me", profile({ sms: false, channel: "SMS" }));
      const t = ticket({ tokenNumber: 9, smsConsent: true });
      api.on("GET", "/queue/my", mine([t]), mine([{ ...t, smsConsent: false }]));
      api.on("GET", "/locations", clinics([]));
      api.on("PATCH", `/queue/${t.id}/alerts`, json({ entry: { id: t.id, smsConsent: false } }));
      await render(<QueueUserView />);
      await screen.findByLabelText("3 people ahead of you");
      await waitFor(() => expect(api.callsTo("GET", "/auth/me")).toHaveLength(1));

      await fireEvent(ticketSwitch(9), "valueChange", false);
      expect(api.call("PATCH", `/queue/${t.id}/alerts`).body).toEqual({ smsConsent: false });
      // Off, with SMS not configured: nothing left to turn on, so the switch goes.
      await waitFor(() => expect(screen.queryByRole("switch")).toBeNull());
      expect(screen.getByText("Turn alerts are off for this visit. Keep this screen open to watch your place.")).toBeTruthy();
    });

    it("disables the other tickets' switches while one change is on its way", async () => {
      const a = ticket({ tokenNumber: 4, smsConsent: true });
      const b = ticket({ tokenNumber: 5, smsConsent: true, locationId: HILL.id, locationName: HILL.name });
      api.on("GET", "/queue/my", mine([a, b]));
      api.on("GET", "/locations", clinics([]));
      const pending = deferred();
      api.on("PATCH", `/queue/${a.id}/alerts`, pending.reply);
      await render(<QueueUserView />);
      const other = () =>
        screen.getByRole("switch", { name: "Text me when my turn is near at Hill Road Clinic, token 5, by SMS" });
      await waitFor(() => expect(ticketSwitch(4)).toBeTruthy());

      await fireEvent(ticketSwitch(4), "valueChange", false);
      await waitFor(() => expect(other().props.disabled).toBe(true));
      expect(ticketSwitch(4).props.disabled).toBeFalsy();
      await fireEvent(other(), "valueChange", false);
      expect(api.callsTo("PATCH", `/queue/${b.id}/alerts`)).toEqual([]);

      pending.resolve(json({ entry: { id: a.id, smsConsent: false } }));
      await waitFor(() => expect(other().props.disabled).toBeFalsy());
    });

    it("isn't shown once the visitor is called", async () => {
      api.on("GET", "/queue/my", mine([ticket({ tokenNumber: 8, status: "IN_PROGRESS", positionAhead: 0, smsConsent: true })]));
      api.on("GET", "/locations", clinics([]));
      await render(<QueueUserView />);
      expect(await screen.findByLabelText("It's your turn. Token 8. Go to the counter now.")).toBeTruthy();
      expect(screen.queryByRole("switch")).toBeNull();
    });

    it("keeps its place in the card's keyboard focus order on Android (QM-201)", async () => {
      api.on("GET", "/queue/my", mine([ticket({ tokenNumber: 4, smsConsent: false })]));
      api.on("GET", "/locations", clinics([]));
      await render(<QueueUserView />);
      await screen.findByLabelText("3 people ahead of you");
      await waitFor(() => expect(boxesSortedWith(ticketSwitch(4))).toEqual([]));
    });
  });

  it("reports a failed leave and keeps the ticket", async () => {
    const t = ticket({ tokenNumber: 5 });
    api.on("GET", "/queue/my", mine([t]));
    api.on("POST", `/queue/${t.id}/cancel`, apiError(409, "ALREADY_CALLED", "You've already been called."));
    await render(<QueueUserView />);
    const leave = "Leave queue at Main Street Clinic, token 5";

    await fireEvent.press(await screen.findByRole("button", { name: leave }));
    await fireEvent.press(button(leave));
    expect(await screen.findByText("You've already been called.")).toBeTruthy();
    expect(screen.getByLabelText("3 people ahead of you")).toBeTruthy();
  });

  it("says when no queues are open", async () => {
    api.on("GET", "/locations", clinics([]));
    await render(<QueueUserView />);
    expect(await screen.findByText("No queues are open right now. Check back later.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Join queue/ })).toBeNull();
  });

  it("shows why the tickets or the clinics couldn't load, and tries again", async () => {
    api.on("GET", "/queue/my", apiError(500, "INTERNAL", "Server error."), mine([]));
    api.on("GET", "/locations", apiError(503, "UNAVAILABLE", "Clinics are unavailable."), clinics([MAIN]));
    await render(<QueueUserView />);

    expect(await screen.findByText("Couldn't load your queue. Try again in a moment.")).toBeTruthy();
    expect(await screen.findByText("Clinics are unavailable.")).toBeTruthy();

    // The tickets' Try again comes first, at the top; the clinics' is in the list.
    await fireEvent.press(screen.getAllByRole("button", { name: "Try again" })[0]!);
    await waitFor(() => expect(screen.queryByText("Couldn't load your queue. Try again in a moment.")).toBeNull());
    expect(screen.getByText("Clinics are unavailable.")).toBeTruthy();

    await fireEvent.press(button("Try again"));
    expect(await screen.findByRole("button", { name: "Join queue at Main Street Clinic" })).toBeTruthy();
    expect(screen.queryByText("Clinics are unavailable.")).toBeNull();
  });
});

/** A queue update arriving on the live stream: the screen re-reads the visitor's tickets. */
async function liveUpdate() {
  await act(async () => {
    await liveSync.onRefresh?.({ cause: "resync" });
  });
}
