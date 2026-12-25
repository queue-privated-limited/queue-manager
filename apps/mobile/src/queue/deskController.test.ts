/**
 * The desk controller (QM-191) on its own, with no screen: the typed client is stubbed, and each
 * answer is released when the test says, to replay the orchestration bugs that reached
 * production (QM-153, QM-149, QM-95, QM-98).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveQueueResponse, MissedEntry, QueueEntryDto, ServiceLocationDto } from "@qm/shared";
import type { ApiRefusal, ApiResult } from "../api/qmApi";
import {
  accessLostNote,
  createDeskController,
  deskLoadErrorShown,
  deskQueueState,
  issuedElsewhereText,
  type DeskDeps,
} from "./deskController";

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

const ok = <T>(data: T): ApiResult<T> => ({ ok: true, status: 200, data });
const refused = (status: number, code: string, message = "", details?: unknown): ApiRefusal => ({
  ok: false,
  status,
  code,
  message,
  ...(details === undefined ? {} : { details }),
});
const live = (
  location: ServiceLocationDto,
  entries: QueueEntryDto[],
  missed: MissedEntry[] = [],
): ApiResult<LiveQueueResponse> =>
  ok({ location, queueDate: "2026-12-18", entries, missed, serverTime: "2026-12-18T05:00:00.000Z" });

/** An answer the test releases when it wants. */
function later<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets every answer already released land. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function stubApi() {
  return {
    queue: {
      staffLocations: vi.fn(async () => ok({ locations: [MAIN] })),
      live: vi.fn(async (locationId: string) => live(locationId === HILL.id ? HILL : MAIN, [])),
      callNext: vi.fn(),
      setStatus: vi.fn(),
      walkIn: vi.fn(),
      startWalkInCode: vi.fn(),
      checkWalkInCode: vi.fn(),
      turnOffWalkInAlerts: vi.fn(),
    },
    me: { get: vi.fn(async () => refused(404, "NOT_FOUND")) },
  };
}

let api: ReturnType<typeof stubApi>;
let announce: ReturnType<typeof vi.fn<(message: string) => void>>;

beforeEach(() => {
  api = stubApi();
  announce = vi.fn<(message: string) => void>();
});

// Every desk a test made, disposed after it so no Undo timer outlives its test.
let desks: ReturnType<typeof createDeskController>[] = [];

afterEach(() => {
  for (const desk of desks) desk.dispose();
  desks = [];
  vi.useRealTimers();
});

function newDesk(extra: Partial<DeskDeps> = {}) {
  const desk = createDeskController({
    api: api as unknown as DeskDeps["api"],
    signedIn: true,
    announce,
    chime: null,
    ...extra,
  });
  desks.push(desk);
  return desk;
}

async function openDesk(extra: Partial<DeskDeps> = {}) {
  const desk = newDesk(extra);
  await desk.loadLocations();
  await settle();
  return desk;
}

describe("desk controller: loading", () => {
  it("selects the first location and loads its queue", async () => {
    api.queue.live.mockResolvedValue(live(MAIN, [entry({ id: "e1", tokenNumber: 1 })]));
    const desk = await openDesk();
    const state = desk.getState();
    expect(state.loading).toBe(false);
    expect(state.selectedLocationId).toBe("loc-1");
    expect(state.entries.map((e) => e.id)).toEqual(["e1"]);
    expect(deskQueueState(state)).toBe("list");
  });

  it("signed out, loads nothing", async () => {
    const desk = await openDesk({ signedIn: false });
    expect(desk.getState().loading).toBe(false);
    expect(api.queue.staffLocations).not.toHaveBeenCalled();
  });

  it("QM-98: a queue that keeps failing keeps one error, and says the banner needn't", async () => {
    api.queue.live.mockResolvedValueOnce(live(MAIN, [])).mockResolvedValue(refused(503, "UNAVAILABLE", "Down."));
    const desk = await openDesk();
    expect(deskLoadErrorShown(desk.getState())).toBe(false);

    await desk.refreshFromSync({ cause: "resync" });
    const first = desk.getState();
    expect(first.queueError).toBe("Down.");
    expect(deskLoadErrorShown(first)).toBe(true);
    // The last loaded queue still shows, with the error beside it.
    expect(first.queueLoaded).toBe(true);

    const seen: string[] = [];
    desk.subscribe(() => seen.push(String(desk.getState().queueError)));
    await desk.refreshFromSync({ cause: "resync" });
    // A failing poll never clears the error, so it doesn't blink or announce again.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((e) => e === "Down.")).toBe(true);

    api.queue.live.mockResolvedValue(live(MAIN, []));
    await desk.refresh();
    expect(deskLoadErrorShown(desk.getState())).toBe(false);
  });
});

describe("desk controller: answers after a location switch (QM-153)", () => {
  it("drops the last location's queue when it lands after the switch", async () => {
    api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
    const slow = later<ApiResult<LiveQueueResponse>>();
    api.queue.live.mockImplementationOnce(() => slow.promise);
    const desk = await openDesk();

    desk.pickLocation(HILL.id);
    await settle();
    expect(desk.getState().selectedLocationId).toBe(HILL.id);

    slow.resolve(live(MAIN, [entry({ id: "main-1", tokenNumber: 1 })]));
    await settle();
    expect(desk.getState().entries).toEqual([]);
    expect(desk.getState().locations.find((l) => l.id === MAIN.id)).toEqual(MAIN);
  });

  describe("today's no-shows (QM-199)", () => {
    const mainMissed: MissedEntry = {
      id: "main-missed-4",
      tokenNumber: 4,
      patientName: "Patient 4",
      entryType: "WALK_IN",
      missedAt: "2026-12-18T04:30:00.000Z",
    };

    /** A desk at Main Street with one no-show to bring back, and Hill Road's load held back. */
    async function deskWithMainNoShow() {
      api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
      api.queue.live.mockResolvedValueOnce(live(MAIN, [], [mainMissed]));
      const hill = later<ApiResult<LiveQueueResponse>>();
      api.queue.live.mockImplementationOnce(() => hill.promise);
      const desk = await openDesk();
      expect(desk.getState().missed).toEqual([mainMissed]);
      return { desk, hill };
    }

    it("goes with a switch, while the new location's queue is loading", async () => {
      const { desk } = await deskWithMainNoShow();
      desk.pickLocation(HILL.id);
      await settle();
      expect(desk.getState().selectedLocationId).toBe(HILL.id);
      expect(desk.getState().missed).toEqual([]);
    });

    it("stays gone when the new location's queue can't load", async () => {
      const { desk, hill } = await deskWithMainNoShow();
      desk.pickLocation(HILL.id);
      hill.resolve(refused(503, "UNAVAILABLE", "Down."));
      await settle();
      expect(desk.getState().queueError).toBe("Down.");
      expect(desk.getState().missed).toEqual([]);
    });

    it("isn't refilled by the last location's answer landing after the switch", async () => {
      api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
      const desk = await openDesk();
      const mainReload = later<ApiResult<LiveQueueResponse>>();
      api.queue.live.mockImplementationOnce(() => mainReload.promise);
      const refreshing = desk.refresh();

      desk.pickLocation(HILL.id);
      mainReload.resolve(live(MAIN, [], [mainMissed]));
      await refreshing;
      await settle();
      expect(desk.getState().selectedLocationId).toBe(HILL.id);
      expect(desk.getState().missed).toEqual([]);
    });
  });

  it("shows a refused Call next only at the location it was made at", async () => {
    api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
    const answer = later<ApiResult<unknown>>();
    api.queue.callNext.mockImplementation(() => answer.promise);
    const desk = await openDesk();

    const calling = desk.callNext();
    expect(desk.getState().callingNext).toBe(true);
    desk.pickLocation(HILL.id);
    answer.resolve(refused(409, "QUEUE_EMPTY", "No one is waiting."));
    await calling;
    expect(desk.getState().error).toBeNull();
    expect(desk.getState().callingNext).toBe(false);
  });

  it("reloads nothing when a Call next lands after the switch", async () => {
    api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
    const answer = later<ApiResult<unknown>>();
    api.queue.callNext.mockImplementation(() => answer.promise);
    const desk = await openDesk();

    const calling = desk.callNext();
    desk.pickLocation(HILL.id);
    await settle();
    const liveCalls = api.queue.live.mock.calls.length;
    answer.resolve(ok({ entry: entry({ id: "e1", tokenNumber: 1, status: "NOTIFIED" }) }));
    await calling;
    expect(api.queue.live.mock.calls.length).toBe(liveCalls);
  });

  it.each([
    ["SMS isn't configured", ok({ user: { id: "op-1" }, alerts: { sms: false } }), false],
    ["the profile can't be read", refused(404, "NOT_FOUND"), false],
    // QM-215: the desk follows alerts.walkIn; an older API doesn't send it and stores no consent.
    ["an older API says only that SMS is configured", ok({ user: { id: "op-1" }, alerts: { sms: true } }), false],
    ["walk-in alerts are off", ok({ user: { id: "op-1" }, alerts: { sms: true, walkIn: false } }), false],
    ["walk-in alerts are on", ok({ user: { id: "op-1" }, alerts: { sms: true, walkIn: true } }), true],
  ])("QM-215: asks for walk-in consent only when the API can use it (%s)", async (_case, profile, consent) => {
    api.me.get.mockResolvedValue(profile as never);
    api.queue.walkIn.mockResolvedValue(ok({ entry: entry({ id: "w7", tokenNumber: 7 }) }));
    const desk = await openDesk();
    expect(desk.getState().smsAlerts).toBe(consent);

    desk.editWalkIn({ patientName: "Asha", phoneNumber: "9876543210", smsConsent: true });
    await desk.submitWalkIn();
    expect(api.queue.walkIn).toHaveBeenCalledWith(expect.objectContaining({ smsConsent: consent }));
  });

  it.each([
    ["SMS", ok({ user: { id: "op-1" }, alerts: { sms: true, channel: "SMS" } }), "SMS"],
    ["no channel from an older API", ok({ user: { id: "op-1" }, alerts: { sms: true } }), null],
    ["a profile that can't be read", refused(404, "NOT_FOUND"), null],
  ])("QM-222: reads the alert channel (%s) for the walk-in form's copy", async (_case, profile, channel) => {
    api.me.get.mockResolvedValue(profile as never);
    const desk = await openDesk();
    expect(desk.getState().alertChannel).toBe(channel);
  });

  it("confirms a walk-in issued after the switch with a note at the new location (QM-156)", async () => {
    api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
    const answer = later<ApiResult<unknown>>();
    api.queue.walkIn.mockImplementation(() => answer.promise);
    const desk = await openDesk();

    desk.editWalkIn({ patientName: "Asha" });
    const issuing = desk.submitWalkIn();
    desk.pickLocation(HILL.id);
    answer.resolve(ok({ entry: entry({ id: "w7", tokenNumber: 7, patientName: "Asha", positionAhead: 0 }) }));
    await issuing;

    const note = "Token 7 issued to Asha at Main Street Clinic.";
    expect(issuedElsewhereText(desk.getState())).toBe(note);
    expect(desk.getState().issued).toBeNull();
    expect(desk.getState().walkIn.patientName).toBe("");
    expect(announce).toHaveBeenCalledWith(note);

    // It belongs to the location it was shown at, and goes with the next pick.
    desk.pickLocation(MAIN.id);
    expect(issuedElsewhereText(desk.getState())).toBeNull();
  });

  it("drops a Close day that lands after the switch, and reloads the one selected", async () => {
    api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
    const desk = await openDesk();
    desk.pickLocation(HILL.id);
    await settle();
    const liveCalls = api.queue.live.mock.calls.length;

    desk.dayChanged({ ...MAIN, closedForToday: true });
    expect(desk.getState().locations.find((l) => l.id === MAIN.id)?.closedForToday).toBe(true);
    expect(api.queue.live.mock.calls.length).toBe(liveCalls);

    desk.dayChanged({ ...HILL, closedForToday: true });
    expect(api.queue.live.mock.calls.length).toBe(liveCalls + 1);
  });
});

describe("desk controller: access lost mid-action (QM-149)", () => {
  it("puts up the access-lost line, not the refusal, once the reload confirms the loss", async () => {
    api.queue.staffLocations
      .mockResolvedValueOnce(ok({ locations: [MAIN, HILL] }))
      .mockResolvedValue(ok({ locations: [HILL] }));
    api.queue.callNext.mockResolvedValue(refused(404, "LOCATION_NOT_FOUND", "Location not found."));
    const desk = await openDesk();

    await desk.callNext();
    await settle();
    const state = desk.getState();
    expect(state.error).toBeNull();
    expect(state.selectedLocationId).toBe(HILL.id);
    expect(accessLostNote(state)).toBe(
      "You no longer have access to Main Street Clinic. Ask your provider if this is a mistake.",
    );

    // The line goes once the operator picks another location.
    api.queue.staffLocations.mockResolvedValue(ok({ locations: [HILL, { ...MAIN, id: "loc-3", name: "Third" }] }));
    await desk.loadLocations();
    desk.pickLocation("loc-3");
    expect(accessLostNote(desk.getState())).toBeNull();
    expect(desk.getState().accessLost).toBeNull();
  });

  it("drops the access-lost line once the lost location is the operator's again", async () => {
    api.queue.staffLocations.mockResolvedValueOnce(ok({ locations: [MAIN, HILL] })).mockResolvedValueOnce(ok({ locations: [HILL] }));
    const desk = await openDesk();
    expect(await desk.handleAccessLost()).toBe("stop");
    expect(accessLostNote(desk.getState())).not.toBeNull();

    api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
    await desk.loadLocations();
    expect(desk.getState().accessLost).toBeNull();
  });

  it("QM-236: ends each token's own action when access goes with two running and a refresh unanswered", async () => {
    const [asha, ravi] = [entry({ id: "e1", tokenNumber: 1 }), entry({ id: "e2", tokenNumber: 2 })];
    const [first, second] = [later<ApiResult<unknown>>(), later<ApiResult<unknown>>()];
    const refresh = later<ApiResult<LiveQueueResponse>>();
    api.queue.staffLocations.mockResolvedValueOnce(ok({ locations: [MAIN, HILL] })).mockResolvedValue(ok({ locations: [HILL] }));
    api.queue.live.mockResolvedValueOnce(live(MAIN, [asha, ravi])).mockImplementationOnce(() => refresh.promise);
    api.queue.setStatus.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    const desk = await openDesk();
    const starting = desk.setStatus(asha, "IN_PROGRESS");
    const refused2 = desk.setStatus(ravi, "IN_PROGRESS");
    first.resolve(ok({ entry: asha }));
    await settle();

    second.resolve(refused(404, "LOCATION_NOT_FOUND", "Location not found."));
    await refused2;
    expect(desk.getState().selectedLocationId).toBe(HILL.id);
    expect(accessLostNote(desk.getState())).toMatch(/^You no longer have access to Main Street Clinic\./);

    // The lost location's refresh is dropped, and waits for nothing at the new one.
    refresh.resolve(live(MAIN, [asha, ravi]));
    await starting;
    expect(desk.getState().updatingEntryIds).toEqual([]);
    expect(desk.getState().entries).toEqual([]);
    api.queue.callNext.mockResolvedValue(ok({ entry: asha }));
    desk.shortcut("callNext");
    expect(api.queue.callNext).toHaveBeenCalledWith(HILL.id);
    await settle();
  });

  it("reads nothing out once the screen has gone", async () => {
    const asha = entry({ id: "e1", tokenNumber: 1 });
    api.queue.live.mockResolvedValue(live(MAIN, [asha]));
    const answer = later<ApiResult<unknown>>();
    api.queue.setStatus.mockImplementationOnce(() => answer.promise);
    const desk = await openDesk();
    const starting = desk.setStatus(asha, "IN_PROGRESS");
    desk.dispose();
    answer.resolve(ok({ entry: asha }));
    await starting;
    // The Undo offer is still made (the state is the screen's to drop), but not read out.
    expect(desk.getState().undo?.message).toBe("Token 1 started.");
    expect(announce).not.toHaveBeenCalled();
  });

  it("shows the refusal when the reload still lists the location", async () => {
    api.queue.setStatus.mockResolvedValue(refused(404, "ENTRY_NOT_FOUND", "Token not found."));
    api.queue.live.mockResolvedValue(live(MAIN, [entry({ id: "e1", tokenNumber: 1 })]));
    const desk = await openDesk();

    await desk.setStatus(entry({ id: "e1", tokenNumber: 1 }), "IN_PROGRESS");
    expect(desk.getState().error).toBe("Token not found.");
    expect(desk.getState().accessLost).toBeNull();
    expect(api.queue.staffLocations).toHaveBeenCalledTimes(2);
  });

  it("checks nothing when the operator picked another location before the refusal landed", async () => {
    api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
    const answer = later<ApiResult<unknown>>();
    api.queue.walkIn.mockImplementation(() => answer.promise);
    const desk = await openDesk();

    desk.editWalkIn({ patientName: "Asha" });
    const issuing = desk.submitWalkIn();
    desk.pickLocation(HILL.id);
    answer.resolve(refused(404, "LOCATION_NOT_FOUND", "Location not found."));
    await issuing;
    expect(api.queue.staffLocations).toHaveBeenCalledTimes(1);
    expect(desk.getState().intakeError).toBeNull();
    expect(desk.getState().accessLost).toBeNull();
  });

  it("answers the live sync: stop once the loss is confirmed, retry while the list can't load", async () => {
    api.queue.staffLocations
      .mockResolvedValueOnce(ok({ locations: [MAIN] }))
      .mockResolvedValueOnce(refused(500, "INTERNAL"))
      .mockResolvedValue(ok({ locations: [] }));
    const desk = await openDesk();

    expect(await desk.handleAccessLost()).toBe("retry");
    expect(desk.getState().accessLost).toBeNull();
    expect(await desk.handleAccessLost()).toBe("stop");
    expect(desk.getState().selectedLocationId).toBeNull();
    expect(accessLostNote(desk.getState())).toMatch(/^You no longer have access to Main Street Clinic\./);
  });
});

describe("desk controller: Undo (QM-64, QM-95)", () => {
  const asha = entry({ id: "e1", tokenNumber: 1, patientName: "Asha" });
  const ravi = entry({ id: "e2", tokenNumber: 2, patientName: "Ravi" });

  it("offers Undo for 10 seconds, at the row's place", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    api.queue.live.mockResolvedValue(live(MAIN, [asha, ravi]));
    api.queue.setStatus.mockResolvedValue(ok({ entry: asha }));
    const desk = newDesk();
    await desk.loadLocations();
    await vi.advanceTimersByTimeAsync(0);

    await desk.setStatus(ravi, "IN_PROGRESS");
    const offer = desk.getState().undo;
    expect(offer).toMatchObject({ entryId: "e2", status: "IN_PROGRESS", target: "WAITING", message: "Token 2 started." });
    expect(offer?.anchor).toEqual({ afterId: "e1", index: 1 });
    expect(announce).toHaveBeenCalledWith("Token 2 started. Undo available for 10 seconds.");

    await vi.advanceTimersByTimeAsync(9_999);
    expect(desk.getState().undo).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(desk.getState().undo).toBeNull();
  });

  it("keeps the bar up while an undo is in flight past the 10 seconds, then drops it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    api.queue.live.mockResolvedValue(live(MAIN, [asha]));
    const undoAnswer = later<ApiResult<unknown>>();
    api.queue.setStatus.mockResolvedValueOnce(ok({ entry: asha })).mockImplementationOnce(() => undoAnswer.promise);
    const desk = newDesk();
    await desk.loadLocations();
    await vi.advanceTimersByTimeAsync(0);

    await desk.setStatus(asha, "IN_PROGRESS");
    const offer = desk.getState().undo!;
    await vi.advanceTimersByTimeAsync(5_000);
    const undoing = desk.undo(offer);
    expect(desk.getState().updatingEntryIds).toEqual(["e1"]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(desk.getState().undo).toBe(offer);

    undoAnswer.resolve(ok({ entry: asha }));
    await undoing;
    expect(desk.getState().undo).toBeNull();
    expect(api.queue.setStatus.mock.calls[1]).toEqual(["e1", { status: "WAITING", expectedStatus: "IN_PROGRESS" }]);
  });

  // QM-210: focus on the bar can then go straight to the row the undo brought back.
  it("keeps the bar until an undo's refresh is in", async () => {
    api.queue.live.mockResolvedValue(live(MAIN, [asha]));
    api.queue.setStatus.mockResolvedValue(ok({ entry: ravi }));
    const desk = newDesk();
    await desk.loadLocations();
    await desk.setStatus(ravi, "NO_SHOW");
    const offer = desk.getState().undo!;

    const refresh = later<Awaited<ReturnType<typeof live>>>();
    const reads = api.queue.live.mock.calls.length;
    api.queue.live.mockImplementationOnce(() => refresh.promise);
    const undoing = desk.undo(offer);
    await vi.waitFor(() => expect(api.queue.live.mock.calls.length).toBe(reads + 1));
    expect(desk.getState().undo).toBe(offer);

    refresh.resolve(live(MAIN, [asha, ravi]));
    await undoing;
    expect(desk.getState().entries.map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(desk.getState().undo).toBeNull();
  });

  it("frees both tokens when the refresh that overtook the other fails (QM-236)", async () => {
    const [own, newest] = [later<ApiResult<LiveQueueResponse>>(), later<ApiResult<LiveQueueResponse>>()];
    api.queue.live
      .mockResolvedValueOnce(live(MAIN, [asha, ravi]))
      .mockImplementationOnce(() => own.promise)
      .mockImplementationOnce(() => newest.promise);
    api.queue.setStatus.mockResolvedValue(ok({ entry: asha }));
    const desk = await openDesk();
    const actions = [desk.setStatus(asha, "IN_PROGRESS"), desk.setStatus(ravi, "IN_PROGRESS")];
    await settle();
    own.resolve(live(MAIN, [asha, ravi]));
    await settle();
    expect(desk.getState().updatingEntryIds).toEqual(["e1", "e2"]);

    newest.reject(new TypeError("Network request failed"));
    await Promise.all(actions);
    expect(desk.getState().updatingEntryIds).toEqual([]);
    expect(desk.getState().queueError).toBe("Network error while loading live queue.");
  });

  it("keeps the offer when another token is moved, and drops it on a location switch", async () => {
    api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
    api.queue.live.mockResolvedValue(live(MAIN, [asha, ravi]));
    api.queue.setStatus.mockResolvedValue(ok({ entry: asha }));
    const desk = await openDesk();

    await desk.setStatus(asha, "IN_PROGRESS");
    const offer = desk.getState().undo;
    // Removing has no Undo (it asks first), so it leaves the other token's offer alone.
    await desk.setStatus(ravi, "CANCELLED", { reason: "Entered by mistake" });
    expect(desk.getState().undo).toBe(offer);

    desk.pickLocation(HILL.id);
    expect(desk.getState().undo).toBeNull();
    desk.dispose();
  });

  it("says nothing was undone when another desk moved the token first, and reloads", async () => {
    api.queue.live.mockResolvedValue(live(MAIN, [asha]));
    api.queue.setStatus.mockResolvedValueOnce(ok({ entry: asha })).mockResolvedValueOnce(refused(409, "STATUS_CHANGED"));
    const desk = await openDesk();
    await desk.setStatus(asha, "IN_PROGRESS");
    const liveCalls = api.queue.live.mock.calls.length;

    await desk.undo(desk.getState().undo!);
    expect(desk.getState().error).toBe("Token 1 changed at another desk; nothing was undone. The queue has been refreshed.");
    expect(desk.getState().undo).toBeNull();
    expect(api.queue.live.mock.calls.length).toBe(liveCalls + 1);
  });

  it("sends the visit notes with Complete, and forgets them after", async () => {
    const serving = entry({ id: "e1", tokenNumber: 1, status: "IN_PROGRESS" });
    api.queue.live.mockResolvedValue(live(MAIN, [serving]));
    api.queue.setStatus.mockResolvedValue(ok({ entry: serving }));
    const desk = await openDesk();

    desk.setNote("e1", "  Follow up  ");
    await desk.setStatus(serving, "COMPLETED");
    expect(api.queue.setStatus).toHaveBeenCalledWith("e1", {
      status: "COMPLETED",
      notes: "Follow up",
      expectedStatus: "IN_PROGRESS",
    });
    expect(desk.getState().notesByEntryId).toEqual({});
  });

  it("reports a status change lost to the network", async () => {
    api.queue.live.mockResolvedValue(live(MAIN, [asha]));
    api.queue.setStatus.mockRejectedValue(new TypeError("Network request failed"));
    const desk = await openDesk();
    await desk.setStatus(asha, "NO_SHOW");
    expect(desk.getState().error).toBe("Network error while updating token status.");
    expect(desk.getState().updatingEntryIds).toEqual([]);
  });
});

describe("desk controller: walk-ins (QM-65)", () => {
  it("reuses the key for a retry, and makes a new one once the form is edited", async () => {
    api.queue.walkIn.mockRejectedValueOnce(new TypeError("Network request failed"));
    api.queue.walkIn.mockRejectedValueOnce(new TypeError("Network request failed"));
    api.queue.walkIn.mockResolvedValue(ok({ entry: entry({ id: "w1", tokenNumber: 1, patientName: "Asha", positionAhead: 2 }) }));
    const desk = await openDesk();

    desk.editWalkIn({ patientName: "Asha" });
    await desk.submitWalkIn();
    expect(desk.getState().intakeError).toMatch(/^Network error while adding walk-in\./);
    await desk.submitWalkIn();
    desk.editWalkIn({ ageText: "34" });
    expect(desk.getState().intakeError).toBeNull();
    await desk.submitWalkIn();

    const keys = api.queue.walkIn.mock.calls.map(([body]) => (body as { idempotencyKey: string }).idempotencyKey);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(desk.getState().issued).toEqual({ entryId: "w1", tokenNumber: 1, patientName: "Asha", positionAhead: 2 });
    expect(desk.getState().submitting).toBe(false);
  });

  it("asks before a second token for a shared phone, then issues it on the same key", async () => {
    api.queue.walkIn
      .mockResolvedValueOnce(refused(409, "DUPLICATE_PHONE", "Duplicate.", { tokenNumber: 3 }))
      .mockResolvedValue(ok({ entry: entry({ id: "w8", tokenNumber: 8, patientName: "Asha" }) }));
    const desk = await openDesk();
    desk.editWalkIn({ patientName: "Asha", phoneNumber: "9876543210" });

    await desk.submitWalkIn();
    expect(desk.getState().duplicatePhone).toEqual({ tokenNumber: 3 });
    await desk.submitWalkIn(true);
    const [first, second] = api.queue.walkIn.mock.calls.map(([body]) => body as Record<string, unknown>);
    expect(second).toMatchObject({ allowDuplicatePhone: true, idempotencyKey: first?.idempotencyKey });
    expect(desk.getState().duplicatePhone).toBeNull();
  });

  it("refuses an empty form without calling the API, and ignores an edit that changes nothing", async () => {
    const desk = await openDesk();
    await desk.submitWalkIn();
    expect(desk.getState().intakeError).toBe("Enter the patient's name.");
    desk.editWalkIn({ patientName: "" });
    expect(desk.getState().intakeError).toBe("Enter the patient's name.");
    expect(api.queue.walkIn).not.toHaveBeenCalled();
  });
});

describe("desk controller: keyboard shortcuts (QM-73)", () => {
  it("does nothing while a desk request is in flight, so a double press never calls twice", async () => {
    const answer = later<ApiResult<unknown>>();
    api.queue.callNext.mockImplementation(() => answer.promise);
    const desk = await openDesk();

    desk.shortcut("callNext");
    desk.shortcut("callNext");
    expect(api.queue.callNext).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith("Calling the next token.");
    answer.resolve(ok({ entry: entry({ id: "e1", tokenNumber: 1 }) }));
    await settle();
  });

  it("does nothing until every row's action has ended (QM-236)", async () => {
    const [first, second] = [later<ApiResult<unknown>>(), later<ApiResult<unknown>>()];
    const [asha, ravi] = [entry({ id: "e1", tokenNumber: 1 }), entry({ id: "e2", tokenNumber: 2 })];
    api.queue.live.mockResolvedValue(live(MAIN, [asha, ravi]));
    api.queue.setStatus.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    api.queue.callNext.mockResolvedValue(ok({ entry: asha }));
    const desk = await openDesk();
    void desk.setStatus(asha, "IN_PROGRESS");
    void desk.setStatus(ravi, "IN_PROGRESS");

    second.resolve(refused(500, "INTERNAL"));
    await settle();
    desk.shortcut("callNext");
    desk.shortcut("start");
    expect(api.queue.callNext).not.toHaveBeenCalled();
    expect(api.queue.setStatus).toHaveBeenCalledTimes(2);

    first.resolve(refused(500, "INTERNAL"));
    await settle();
    desk.shortcut("callNext");
    expect(api.queue.callNext).toHaveBeenCalledTimes(1);
    await settle();
  });

  it("starts the lowest waiting token, and says when there is nothing to act on", async () => {
    api.queue.live.mockResolvedValue(
      live(MAIN, [entry({ id: "e3", tokenNumber: 3 }), entry({ id: "e2", tokenNumber: 2, status: "NOTIFIED" })]),
    );
    api.queue.setStatus.mockResolvedValue(ok({ entry: entry({ id: "e2", tokenNumber: 2 }) }));
    const desk = await openDesk();

    desk.shortcut("complete");
    expect(announce).toHaveBeenLastCalledWith("No token is being served.");
    desk.shortcut("undo");
    expect(announce).toHaveBeenLastCalledWith("Nothing to undo.");
    desk.shortcut("start");
    await settle();
    expect(api.queue.setStatus).toHaveBeenCalledWith("e2", { status: "IN_PROGRESS", expectedStatus: "NOTIFIED" });

    api.queue.live.mockResolvedValue(live(MAIN, []));
    await desk.refresh();
    desk.shortcut("start");
    expect(announce).toHaveBeenLastCalledWith("No one is waiting.");
    desk.shortcut("noShow");
    expect(announce).toHaveBeenLastCalledWith("No token on the board.");
  });
});

// QM-215: the visitor reads back a code at the desk before a walk-in is texted.
describe("walk-in desk code", () => {
  const waiting = entry({ id: "w7", tokenNumber: 7, phoneConfirmed: false });
  const openWith = async (entries: QueueEntryDto[] = [waiting]) => {
    api.queue.live.mockImplementation(async () => live(MAIN, entries));
    return openDesk();
  };
  const codeOf = (desk: ReturnType<typeof createDeskController>) => desk.getState().walkInCodes.w7;

  it("asks for a code, then confirms the ticket and re-reads the queue", async () => {
    api.queue.startWalkInCode.mockResolvedValue(ok({ status: "CODE_SENT_IF_ALLOWED" }));
    api.queue.checkWalkInCode.mockResolvedValue(ok({ entry: { id: "w7", phoneConfirmed: true } }));
    const desk = await openWith();
    await desk.sendWalkInCode(waiting);
    expect(codeOf(desk)).toMatchObject({ sent: true, busy: null, error: null });
    expect(codeOf(desk)!.resendAt).toBeGreaterThan(Date.now());

    desk.editWalkInCode("w7", " 123456 ");
    const reads = api.queue.live.mock.calls.length;
    await desk.checkWalkInCode(waiting);
    expect(api.queue.checkWalkInCode).toHaveBeenCalledWith("w7", { code: "123456" });
    expect(api.queue.live.mock.calls.length).toBe(reads + 1);
    expect(codeOf(desk)).toBeUndefined();
    expect(announce).toHaveBeenLastCalledWith("Phone confirmed for token 7. They'll get turn alerts.");
  });

  it("sends no second request while one is in flight, or inside the resend minute", async () => {
    const answer = later<ApiResult<unknown>>();
    api.queue.startWalkInCode.mockImplementation(() => answer.promise);
    const desk = await openWith();
    const sending = desk.sendWalkInCode(waiting);
    await desk.sendWalkInCode(waiting);
    answer.resolve(ok({ status: "CODE_SENT_IF_ALLOWED" }));
    await sending;
    await desk.sendWalkInCode(waiting);
    expect(api.queue.startWalkInCode).toHaveBeenCalledTimes(1);
  });

  it("checks a malformed code without the API, and keeps the panel open on a wrong one", async () => {
    api.queue.startWalkInCode.mockResolvedValue(ok({ status: "CODE_SENT_IF_ALLOWED" }));
    api.queue.checkWalkInCode.mockResolvedValue(refused(400, "PHONE_CODE_INCORRECT", "That code isn't right."));
    const desk = await openWith();
    await desk.sendWalkInCode(waiting);
    desk.editWalkInCode("w7", "12");
    await desk.checkWalkInCode(waiting);
    expect(api.queue.checkWalkInCode).not.toHaveBeenCalled();
    expect(codeOf(desk)!.error).toBe("Enter the 6-digit code the visitor reads out.");
    desk.editWalkInCode("w7", "000000");
    expect(codeOf(desk)!.error).toBeNull();
    await desk.checkWalkInCode(waiting);
    expect(codeOf(desk)).toMatchObject({ sent: true, error: "That code isn't right." });
  });

  it("re-reads the queue when the ticket changed at another desk", async () => {
    api.queue.startWalkInCode.mockResolvedValue(refused(409, "PHONE_ALREADY_CONFIRMED", "Already confirmed."));
    const desk = await openWith();
    const reads = api.queue.live.mock.calls.length;
    await desk.sendWalkInCode(waiting);
    expect(api.queue.live.mock.calls.length).toBe(reads + 1);
    // The panel goes with the re-read, so the desk's own error line says why.
    expect(codeOf(desk)).toBeUndefined();
    expect(desk.getState().error).toBe("Already confirmed.");
  });

  it("says the network failed, and how long a limit lasts", async () => {
    api.queue.startWalkInCode.mockRejectedValueOnce(new TypeError("offline"));
    const desk = await openWith();
    await desk.sendWalkInCode(waiting);
    expect(codeOf(desk)!.error).toBe("No connection. Check your internet and try again.");
    api.queue.startWalkInCode.mockResolvedValueOnce(refused(429, "RATE_LIMITED", "Wait.", { limit: "ORGANIZATION", retryAfterSeconds: 40 }));
    await desk.sendWalkInCode(waiting);
    expect(codeOf(desk)).toMatchObject({ sent: false, error: "Wait. Try again in 40 seconds." });
    api.queue.startWalkInCode.mockResolvedValueOnce(refused(429, "RATE_LIMITED", "No more codes for this ticket.", { limit: "TICKET" }));
    await desk.sendWalkInCode(waiting);
    expect(codeOf(desk)!.error).toBe("No more codes for this ticket.");
  });

  // A code asked for at another desk, before a reload, or by a request whose answer was lost.
  it("lets staff enter a code the API says was already sent", async () => {
    const desk = await openWith();
    api.queue.startWalkInCode.mockResolvedValueOnce(refused(429, "RATE_LIMITED", "Sent.", { limit: "COOLDOWN", retryAfterSeconds: 40 }));
    await desk.sendWalkInCode(waiting);
    expect(codeOf(desk)).toMatchObject({ sent: true, error: "Sent. Try again in 40 seconds." });
    expect(codeOf(desk)!.resendAt).toBeGreaterThan(Date.now() + 30_000);

    const another = await openWith();
    api.queue.startWalkInCode.mockResolvedValueOnce(refused(429, "RATE_LIMITED", "No more codes.", { limit: "TICKET" }));
    await another.sendWalkInCode(waiting);
    expect(codeOf(another)).toMatchObject({ sent: true, error: "No more codes." });
  });

  it("stops offering a code once confirmed, though the re-read fails", async () => {
    api.queue.startWalkInCode.mockResolvedValue(ok({ status: "CODE_SENT_IF_ALLOWED" }));
    api.queue.checkWalkInCode.mockResolvedValue(ok({ entry: { id: "w7", phoneConfirmed: true } }));
    const desk = await openWith();
    await desk.sendWalkInCode(waiting);
    desk.editWalkInCode("w7", "123456");
    api.queue.live.mockRejectedValue(new TypeError("offline"));
    expect(await desk.checkWalkInCode(waiting)).toBe(true);
    expect(desk.getState().entries[0]).toMatchObject({ id: "w7", phoneConfirmed: true });
  });

  it("drops a code answer that lands after a location switch", async () => {
    api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
    const answer = later<ApiResult<unknown>>();
    api.queue.startWalkInCode.mockImplementation(() => answer.promise);
    const desk = await openWith();
    const sending = desk.sendWalkInCode(waiting);
    desk.pickLocation(HILL.id);
    announce.mockClear();
    answer.resolve(refused(429, "RATE_LIMITED", "Sent.", { limit: "COOLDOWN", retryAfterSeconds: 40 }));
    await sending;
    expect(desk.getState().walkInCodes).toEqual({});
    expect(announce).not.toHaveBeenCalled();
  });

  it("forgets codes when the location changes", async () => {
    api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
    api.queue.startWalkInCode.mockResolvedValue(ok({ status: "CODE_SENT_IF_ALLOWED" }));
    const desk = await openWith();
    await desk.sendWalkInCode(waiting);
    desk.pickLocation(HILL.id);
    expect(desk.getState().walkInCodes).toEqual({});
  });
});

// QM-227: a walk-in has no account, so staff turn their alerts off when they ask.
describe("turning a walk-in's alerts off", () => {
  const confirmed = entry({ id: "w7", tokenNumber: 7, phoneConfirmed: true });
  const waiting = { ...confirmed, phoneConfirmed: false };
  const off = { ...confirmed, phoneConfirmed: undefined };
  const OFF = () => ok({ entry: { id: "w7", smsConsent: false } });
  const openWith = async (entries: QueueEntryDto[]) => {
    api.queue.live.mockImplementation(async () => live(MAIN, entries));
    return openDesk();
  };

  it("asks first, then turns them off, says so and re-reads the queue", async () => {
    api.queue.turnOffWalkInAlerts.mockResolvedValue(OFF());
    const desk = await openWith([confirmed]);
    desk.askAlertsOff("w7");
    expect(desk.getState().alertsOff).toEqual({ entryId: "w7", busy: false, error: null });
    expect(api.queue.turnOffWalkInAlerts).not.toHaveBeenCalled();
    desk.keepAlerts();
    expect(desk.getState().alertsOff).toBeNull();

    desk.askAlertsOff("w7");
    const reads = api.queue.live.mock.calls.length;
    api.queue.live.mockImplementation(async () => live(MAIN, [off]));
    expect(await desk.turnOffAlerts(confirmed)).toBe(true);
    expect(api.queue.turnOffWalkInAlerts).toHaveBeenCalledWith("w7");
    expect(api.queue.live.mock.calls.length).toBe(reads + 1);
    expect(desk.getState().alertsOff).toBeNull();
    expect(announce).toHaveBeenLastCalledWith("Turn alerts are off for token 7.");
  });

  it("stops showing alerts on, and drops an open code, though the re-read fails", async () => {
    api.queue.startWalkInCode.mockResolvedValue(ok({ status: "CODE_SENT_IF_ALLOWED" }));
    api.queue.turnOffWalkInAlerts.mockResolvedValue(OFF());
    const desk = await openWith([waiting]);
    await desk.sendWalkInCode(waiting);
    desk.askAlertsOff("w7");
    api.queue.live.mockRejectedValue(new TypeError("offline"));
    expect(await desk.turnOffAlerts(waiting)).toBe(true);
    expect(desk.getState().entries[0]!.phoneConfirmed).toBeUndefined();
    expect(desk.getState().walkInCodes).toEqual({});
  });

  it("sends one request at a time, and can't be dismissed meanwhile", async () => {
    const answer = later<ApiResult<unknown>>();
    api.queue.turnOffWalkInAlerts.mockImplementation(() => answer.promise);
    const desk = await openWith([confirmed]);
    desk.askAlertsOff("w7");
    const turning = desk.turnOffAlerts(confirmed);
    expect(desk.getState().alertsOff).toMatchObject({ busy: true });
    expect(await desk.turnOffAlerts(confirmed)).toBe(false);
    desk.keepAlerts();
    desk.askAlertsOff("w8");
    expect(desk.getState().alertsOff).toMatchObject({ entryId: "w7", busy: true });
    answer.resolve(OFF());
    expect(await turning).toBe(true);
    expect(api.queue.turnOffWalkInAlerts).toHaveBeenCalledTimes(1);
  });

  it("keeps the question open with the reason when it fails, so staff can try again", async () => {
    const desk = await openWith([confirmed]);
    desk.askAlertsOff("w7");
    api.queue.turnOffWalkInAlerts.mockRejectedValueOnce(new TypeError("offline"));
    expect(await desk.turnOffAlerts(confirmed)).toBe(false);
    expect(desk.getState().alertsOff).toEqual({ entryId: "w7", busy: false, error: "No connection. Check your internet and try again." });
    api.queue.turnOffWalkInAlerts.mockResolvedValueOnce(refused(429, "RATE_LIMITED", "Too many alert changes."));
    expect(await desk.turnOffAlerts(confirmed)).toBe(false);
    expect(desk.getState().alertsOff!.error).toBe("Too many alert changes.");
    expect(desk.getState().entries[0]!.phoneConfirmed).toBe(true);
  });

  it("closes the question and re-reads the queue when the ticket is gone", async () => {
    api.queue.turnOffWalkInAlerts.mockResolvedValue(refused(404, "ENTRY_NOT_FOUND", "Not found."));
    const desk = await openWith([confirmed]);
    desk.askAlertsOff("w7");
    const reads = api.queue.live.mock.calls.length;
    expect(await desk.turnOffAlerts(confirmed)).toBe(false);
    expect(desk.getState()).toMatchObject({ alertsOff: null, error: "Not found." });
    expect(api.queue.live.mock.calls.length).toBeGreaterThan(reads);
  });

  it("drops an answer that lands after a location switch, and the question with it", async () => {
    api.queue.staffLocations.mockResolvedValue(ok({ locations: [MAIN, HILL] }));
    const answer = later<ApiResult<unknown>>();
    api.queue.turnOffWalkInAlerts.mockImplementation(() => answer.promise);
    const desk = await openWith([confirmed]);
    desk.askAlertsOff("w7");
    const turning = desk.turnOffAlerts(confirmed);
    desk.pickLocation(HILL.id);
    expect(desk.getState().alertsOff).toBeNull();
    announce.mockClear();
    answer.resolve(OFF());
    expect(await turning).toBe(false);
    expect(announce).not.toHaveBeenCalled();
  });

  // The API holds a check's answer for 1.5 s, so alerts turned off meanwhile answer first.
  it("doesn't say alerts are on when a code's answer lands after they were turned off", async () => {
    api.queue.startWalkInCode.mockResolvedValue(ok({ status: "CODE_SENT_IF_ALLOWED" }));
    api.queue.turnOffWalkInAlerts.mockResolvedValue(OFF());
    const answer = later<ApiResult<unknown>>();
    api.queue.checkWalkInCode.mockImplementation(() => answer.promise);
    const desk = await openWith([waiting]);
    await desk.sendWalkInCode(waiting);
    desk.editWalkInCode("w7", "123456");
    const checking = desk.checkWalkInCode(waiting);
    api.queue.live.mockRejectedValue(new TypeError("offline"));
    desk.askAlertsOff("w7");
    expect(await desk.turnOffAlerts(waiting)).toBe(true);
    answer.resolve(ok({ entry: { id: "w7", phoneConfirmed: true } }));
    expect(await checking).toBe(false);
    expect(desk.getState().entries[0]!.phoneConfirmed).toBeUndefined();
    expect(announce).toHaveBeenLastCalledWith("Turn alerts are off for token 7.");
  });

  it("doesn't outlive its row: a token that comes back, or alerts another desk turned off, ask nothing", async () => {
    api.queue.setStatus.mockResolvedValue(ok({ entry: confirmed }));
    const desk = await openWith([confirmed]);
    desk.askAlertsOff("w7");
    api.queue.live.mockImplementation(async () => live(MAIN, []));
    await desk.setStatus(confirmed, "NO_SHOW");
    api.queue.live.mockImplementation(async () => live(MAIN, [confirmed]));
    await desk.refresh();
    expect(desk.getState().entries).toHaveLength(1);
    expect(desk.getState().alertsOff).toBeNull();

    desk.askAlertsOff("w7");
    api.queue.live.mockImplementation(async () => live(MAIN, [off]));
    await desk.refresh();
    expect(desk.getState().alertsOff).toBeNull();
  });

  it("asks one question at a time: this or Remove", async () => {
    const desk = await openWith([confirmed]);
    desk.askRemove("w7");
    desk.askAlertsOff("w7");
    expect(desk.getState()).toMatchObject({ confirmRemoveId: null, alertsOff: { entryId: "w7" } });
    desk.askRemove("w7");
    expect(desk.getState()).toMatchObject({ confirmRemoveId: "w7", alertsOff: null });
  });

  it("answers before the queue is re-read, so focus needn't wait for it", async () => {
    api.queue.turnOffWalkInAlerts.mockResolvedValue(OFF());
    const desk = await openWith([confirmed]);
    desk.askAlertsOff("w7");
    api.queue.live.mockImplementation(() => new Promise(() => undefined));
    expect(await desk.turnOffAlerts(confirmed)).toBe(true);
  });

  it("shows no error for a code check this desk's own turning off refused", async () => {
    api.queue.startWalkInCode.mockResolvedValue(ok({ status: "CODE_SENT_IF_ALLOWED" }));
    api.queue.turnOffWalkInAlerts.mockResolvedValue(OFF());
    const answer = later<ApiResult<unknown>>();
    api.queue.checkWalkInCode.mockImplementation(() => answer.promise);
    const desk = await openWith([waiting]);
    await desk.sendWalkInCode(waiting);
    desk.editWalkInCode("w7", "123456");
    const checking = desk.checkWalkInCode(waiting);
    api.queue.live.mockImplementation(async () => live(MAIN, [off]));
    desk.askAlertsOff("w7");
    await desk.turnOffAlerts(waiting);
    answer.resolve(refused(409, "WALK_IN_ALERTS_OFF", "Turn alerts are off for this ticket."));
    expect(await checking).toBe(false);
    expect(desk.getState()).toMatchObject({ error: null, walkInCodes: {} });
  });

  it("re-reads the queue when another desk turned them off while a code was asked for", async () => {
    api.queue.startWalkInCode.mockResolvedValue(refused(409, "WALK_IN_ALERTS_OFF", "Turn alerts are off for this ticket."));
    const desk = await openWith([waiting]);
    const reads = api.queue.live.mock.calls.length;
    await desk.sendWalkInCode(waiting);
    expect(api.queue.live.mock.calls.length).toBe(reads + 1);
    expect(desk.getState().error).toBe("Turn alerts are off for this ticket.");
  });
});
