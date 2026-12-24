/**
 * The visitor controller (QM-191) on its own, with no screen: the typed client is stubbed, and each
 * answer is released when the test says.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIVE_TICKET_LIMIT_MESSAGE, MAX_ACTIVE_TICKETS, type MyQueueResponse, type QueueEntryDto } from "@qm/shared";
import type { ApiRefusal, ApiResult } from "../api/qmApi";
import { isRecentVisit } from "./outcome";
import {
  activeTickets,
  createVisitorController,
  firstSeenAheadOf,
  visitorLoadErrorShown,
  type VisitorDeps,
} from "./visitorController";

let nextId = 0;
function ticket(overrides: Partial<QueueEntryDto> = {}): QueueEntryDto {
  nextId += 1;
  return {
    id: `t${nextId}`,
    locationId: "loc-1",
    locationName: "Main Street Clinic",
    patientName: "Asha",
    queueDate: "2026-12-18",
    entryType: "ONLINE",
    status: "WAITING",
    tokenNumber: 4,
    positionAhead: 3,
    createdAt: "2026-12-18T04:00:00.000Z",
    ...overrides,
  };
}

const ok = <T>(data: T): ApiResult<T> => ({ ok: true, status: 200, data });
const refused = (status: number, code: string, message = ""): ApiRefusal => ({ ok: false, status, code, message });
const mine = (entries: QueueEntryDto[]): ApiResult<MyQueueResponse> => ok({ entries });

function later<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function stubApi() {
  return {
    queue: {
      my: vi.fn(async () => mine([])),
      join: vi.fn(async () => ok({ entry: ticket() })),
      cancel: vi.fn(async () => ok({ entry: ticket({ status: "CANCELLED" }) })),
      setAlerts: vi.fn(async (id: string, body: { smsConsent: boolean }): Promise<ApiResult<{ entry: { id: string; smsConsent: boolean } }>> =>
        ok({ entry: { id, smsConsent: body.smsConsent } }),
      ),
    },
    // QM-212: whether SMS alerts can be turned on.
    me: { get: vi.fn(async () => ok({ user: { id: "user-1" }, alerts: { sms: true } })) },
  };
}

// QM-216: the tickets are set on 2026-12-18 at this time, and the controller reads how a visit
// ended only for a recent queue day (isRecentVisit), so the tests run on that clock.
const FIXTURE_TIME = "2026-12-18T05:00:00.000Z";

it("runs on the fixtures' clock, not the device's (QM-216)", () => {
  expect(new Date().toISOString()).toBe(FIXTURE_TIME);
  expect(isRecentVisit({ queueDate: "2026-12-18" })).toBe(true);
});

let api: ReturnType<typeof stubApi>;
let announce: ReturnType<typeof vi.fn<(message: string) => void>>;
let clinics: { now: ReturnType<typeof vi.fn<() => Promise<void>>>; afterQueueUpdate: ReturnType<typeof vi.fn<() => Promise<void>>> };

beforeEach(() => {
  // Only Date: the controller's promises and timers run as they do on a device.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FIXTURE_TIME);
  api = stubApi();
  announce = vi.fn<(message: string) => void>();
  clinics = { now: vi.fn(async () => undefined), afterQueueUpdate: vi.fn(async () => undefined) };
});

afterEach(() => {
  vi.useRealTimers();
});

async function openQueue(extra: Partial<VisitorDeps> = {}) {
  const visitor = createVisitorController({
    api: api as unknown as VisitorDeps["api"],
    signedIn: true,
    announce,
    clinics,
    ...extra,
  });
  await visitor.load();
  return visitor;
}

describe("visitor controller: tickets", () => {
  it("loads the visitor's tickets and remembers where each one's ring started", async () => {
    const t = ticket({ positionAhead: 3 });
    api.queue.my.mockResolvedValueOnce(mine([t])).mockResolvedValue(mine([{ ...t, positionAhead: 1 }]));
    const visitor = await openQueue();
    expect(visitor.getState().loading).toBe(false);
    expect(activeTickets(visitor.getState().entries)).toHaveLength(1);

    await visitor.load();
    expect(visitor.getState().entries[0]?.positionAhead).toBe(1);
    expect(firstSeenAheadOf(visitor.getState().entries[0]!)).toBe(3);
  });

  it("signed out, loads nothing", async () => {
    const visitor = await openQueue({ signedIn: false });
    expect(visitor.getState().loading).toBe(false);
    expect(api.queue.my).not.toHaveBeenCalled();
  });

  it("shows only the newest load's answer when loads overlap", async () => {
    const older = later<ApiResult<MyQueueResponse>>();
    const visitor = await openQueue();
    api.queue.my.mockImplementationOnce(() => older.promise).mockResolvedValueOnce(mine([ticket()]));

    const first = visitor.load();
    await visitor.load();
    older.resolve(mine([]));
    await first;
    expect(visitor.getState().entries).toHaveLength(1);
  });

  it("announces being called once, when a load shows it (QM-63)", async () => {
    const t = ticket({ tokenNumber: 7 });
    api.queue.my.mockResolvedValueOnce(mine([t])).mockResolvedValue(mine([{ ...t, status: "IN_PROGRESS", positionAhead: 0 }]));
    const visitor = await openQueue();
    expect(announce).not.toHaveBeenCalled();

    await visitor.load();
    await visitor.load();
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith("It's your turn. Token 7. Go to the counter now.");
  });

  it("announces how a visit ended, and nothing for the same tickets read again", async () => {
    const t = ticket({ tokenNumber: 5 });
    api.queue.my
      .mockResolvedValueOnce(mine([t]))
      .mockResolvedValueOnce(mine([{ ...t }]))
      .mockResolvedValue(mine([{ ...t, status: "NO_SHOW", positionAhead: 0 }]));
    const visitor = await openQueue();
    await visitor.load();
    expect(announce).not.toHaveBeenCalled();

    await visitor.load();
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce.mock.calls[0]?.[0]).toMatch(/token 5/i);
  });

  it("reads nothing out once the screen has gone", async () => {
    const t = ticket();
    const called = later<ApiResult<MyQueueResponse>>();
    api.queue.my.mockResolvedValueOnce(mine([t])).mockImplementationOnce(() => called.promise);
    const visitor = await openQueue();
    const loading = visitor.load();
    visitor.dispose();
    called.resolve(mine([{ ...t, status: "IN_PROGRESS" }]));
    await loading;
    expect(visitor.getState().entries[0]?.status).toBe("IN_PROGRESS");
    expect(announce).not.toHaveBeenCalled();
  });

  it("QM-98: a failed load says so once, and the next load that works clears it", async () => {
    api.queue.my.mockResolvedValueOnce(refused(500, "INTERNAL")).mockRejectedValueOnce(new TypeError("offline"));
    const visitor = await openQueue();
    expect(visitor.getState().error).toEqual({ from: "load", message: "Couldn't load your queue. Try again in a moment." });
    expect(visitorLoadErrorShown(visitor.getState())).toBe(true);

    await visitor.load();
    expect(visitor.getState().error?.message).toBe("No connection. Check your internet and try again.");

    await visitor.load();
    expect(visitor.getState().error).toBeNull();
    expect(visitorLoadErrorShown(visitor.getState())).toBe(false);
  });

  it("keeps a failed join's error through re-reads, and the banner isn't told it is a load error", async () => {
    api.queue.join.mockResolvedValue(refused(409, "QUEUE_CLOSED", "This queue has closed for today."));
    const visitor = await openQueue();

    await visitor.join("loc-1");
    await visitor.syncRefresh({ cause: "resync" });
    expect(visitor.getState().error).toEqual({ from: "action", message: "This queue has closed for today." });
    expect(visitorLoadErrorShown(visitor.getState())).toBe(false);

    // Try again clears it.
    await visitor.retry();
    expect(visitor.getState().error).toBeNull();
  });
});

describe("visitor controller: joining", () => {
  it("joins with the alerts choice, then re-reads the tickets and the clinics", async () => {
    const answer = later<ApiResult<{ entry: QueueEntryDto }>>();
    api.queue.join.mockImplementationOnce(() => answer.promise);
    const visitor = await openQueue();
    await visitor.loadAlerts();
    visitor.setAlertsOn(true);

    const joining = visitor.join("loc-1");
    expect(visitor.getState().joiningId).toBe("loc-1");
    answer.resolve(ok({ entry: ticket() }));
    await joining;
    expect(api.queue.join).toHaveBeenCalledWith(
      expect.objectContaining({ locationId: "loc-1", smsConsent: true, idempotencyKey: expect.any(String) }),
    );
    expect(clinics.now).toHaveBeenCalledTimes(1);
    expect(api.queue.my).toHaveBeenCalledTimes(2);
    expect(visitor.getState().joiningId).toBeNull();
  });

  it.each([
    ["before it is read", null],
    ["when SMS isn't configured", ok({ user: { id: "user-1" }, alerts: { sms: false } })],
    ["when the API predates alerts", ok({ user: { id: "user-1" } })],
    ["when the profile can't be read", refused(500, "INTERNAL")],
  ])("QM-212: joins without consent %s, whatever the switch held", async (_case, answer) => {
    if (answer) api.me.get.mockResolvedValueOnce(answer as never);
    const visitor = await openQueue();
    if (answer) await visitor.loadAlerts();
    visitor.setAlertsOn(true);
    await visitor.join("loc-1");
    expect(visitor.getState().smsAlerts).toBe(false);
    expect(api.queue.join).toHaveBeenCalledWith(expect.objectContaining({ smsConsent: false }));
  });

  it.each([
    ["SMS", ok({ user: { id: "user-1" }, alerts: { sms: true, channel: "SMS" } }), "SMS"],
    ["WhatsApp", ok({ user: { id: "user-1" }, alerts: { sms: true, channel: "WHATSAPP" } }), "WHATSAPP"],
    ["no channel from an older API", ok({ user: { id: "user-1" }, alerts: { sms: true } }), null],
    ["a profile that can't be read", refused(500, "INTERNAL"), null],
  ])("QM-222: reads the alert channel (%s) for the screen's copy", async (_case, answer, channel) => {
    api.me.get.mockResolvedValueOnce(answer as never);
    const visitor = await openQueue();
    expect(visitor.getState().alertChannel).toBeNull();
    await visitor.loadAlerts();
    expect(visitor.getState().alertChannel).toBe(channel);
  });

  it("QM-74: shows the ticket limit beside the clinic, until a ticket ends", async () => {
    const held = Array.from({ length: MAX_ACTIVE_TICKETS }, (_, i) => ticket({ locationId: `held-${i}` }));
    api.queue.my.mockResolvedValueOnce(mine(held));
    api.queue.join.mockResolvedValue(refused(409, "ACTIVE_TICKET_LIMIT", "Limit reached."));
    const visitor = await openQueue();

    await visitor.join("loc-9");
    expect(visitor.getState().joinError).toEqual({ locationId: "loc-9", message: ACTIVE_TICKET_LIMIT_MESSAGE });
    expect(visitor.getState().error).toBeNull();

    // Still at the cap: a re-read keeps the note.
    api.queue.my.mockResolvedValueOnce(mine(held));
    await visitor.load();
    expect(visitor.getState().joinError).not.toBeNull();

    api.queue.my.mockResolvedValueOnce(mine([{ ...held[0]!, status: "COMPLETED" }, ...held.slice(1)]));
    await visitor.load();
    expect(visitor.getState().joinError).toBeNull();
  });

  it("reports a join lost to the network at the top", async () => {
    api.queue.join.mockRejectedValue(new TypeError("offline"));
    const visitor = await openQueue();
    await visitor.join("loc-1");
    expect(visitor.getState().error).toEqual({
      from: "action",
      message: "No connection. Check your internet and try joining again.",
    });
  });
});

describe("visitor controller: leaving (QM-64, QM-111)", () => {
  it("asks first, and leaves", async () => {
    const t = ticket();
    api.queue.my.mockResolvedValueOnce(mine([t])).mockResolvedValue(mine([{ ...t, status: "CANCELLED" }]));
    const visitor = await openQueue();

    visitor.askLeave(t.id);
    expect(visitor.getState().confirmLeaveId).toBe(t.id);
    visitor.stay();
    expect(visitor.getState().confirmLeaveId).toBeNull();

    visitor.askLeave(t.id);
    await visitor.leave(t.id);
    expect(api.queue.cancel).toHaveBeenCalledWith(t.id);
    expect(activeTickets(visitor.getState().entries)).toEqual([]);
    expect(clinics.now).toHaveBeenCalledTimes(1);
  });

  it("shows a failed leave in its confirmation while it is open", async () => {
    const t = ticket();
    api.queue.my.mockResolvedValue(mine([t]));
    api.queue.cancel.mockResolvedValue(refused(409, "ALREADY_CALLED", "You've already been called."));
    const visitor = await openQueue();

    visitor.askLeave(t.id);
    await visitor.leave(t.id);
    expect(visitor.getState().leaveError).toEqual({ entryId: t.id, message: "You've already been called." });
    expect(visitor.getState().error).toBeNull();
    expect(visitor.getState().cancellingId).toBeNull();
  });

  it("shows it at the top once the visitor tapped Stay, or the ticket was called meanwhile", async () => {
    const t = ticket();
    api.queue.my.mockResolvedValueOnce(mine([t]));
    const stayed = later<ApiResult<{ entry: QueueEntryDto }>>();
    api.queue.cancel.mockImplementationOnce(() => stayed.promise);
    const visitor = await openQueue();

    visitor.askLeave(t.id);
    const leaving = visitor.leave(t.id);
    visitor.stay();
    stayed.resolve(refused(409, "ALREADY_CALLED", "You've already been called."));
    await leaving;
    expect(visitor.getState().leaveError).toBeNull();
    expect(visitor.getState().error).toEqual({ from: "action", message: "You've already been called." });

    // Called while the leave was running: the confirmation is no longer shown.
    api.queue.my.mockResolvedValueOnce(mine([{ ...t, status: "IN_PROGRESS" }]));
    api.queue.cancel.mockRejectedValueOnce(new TypeError("offline"));
    visitor.askLeave(t.id);
    await visitor.load();
    await visitor.leave(t.id);
    expect(visitor.getState().leaveError).toBeNull();
    expect(visitor.getState().error?.message).toBe("No connection. Check your internet and try again.");
  });
});

describe("visitor controller: live sync (QM-90, QM-102)", () => {
  it("re-reads the clinics only for an update at a clinic where the visitor holds a ticket", async () => {
    api.queue.my.mockResolvedValue(mine([ticket({ locationId: "loc-1" })]));
    const visitor = await openQueue();

    await visitor.syncRefresh({ cause: "resync" });
    await visitor.syncRefresh({ cause: "event", locationIds: ["loc-2"] });
    expect(clinics.afterQueueUpdate).not.toHaveBeenCalled();

    await visitor.syncRefresh({ cause: "event", locationIds: ["loc-1"] });
    expect(clinics.afterQueueUpdate).toHaveBeenCalledTimes(1);
    expect(api.queue.my).toHaveBeenCalledTimes(4);
  });
});

// QM-75: a ticket's own alerts switch.
describe("visitor controller: a ticket's alerts", () => {
  it("keeps the new consent when a load started before the change lands after it", async () => {
    const t = ticket({ smsConsent: false });
    api.queue.my.mockResolvedValueOnce(mine([t]));
    const visitor = await openQueue();

    // A live-sync re-read is in flight with the old consent.
    const stale = later<ApiResult<MyQueueResponse>>();
    api.queue.my.mockReturnValueOnce(stale.promise).mockResolvedValue(mine([{ ...t, smsConsent: true }]));
    const syncing = visitor.load();

    await visitor.setTicketAlerts(t.id, true);
    expect(api.queue.setAlerts).toHaveBeenCalledWith(t.id, { smsConsent: true });
    expect(visitor.getState().entries[0]?.smsConsent).toBe(true);

    stale.resolve(mine([{ ...t, smsConsent: false }]));
    await syncing;
    await vi.waitFor(() => expect(api.queue.my).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(visitor.getState().entries[0]?.smsConsent).toBe(true));
  });

  it("re-reads the tickets after a refusal, so a ticket that ended leaves the screen", async () => {
    const t = ticket({ smsConsent: true });
    api.queue.my.mockResolvedValueOnce(mine([t])).mockResolvedValue(mine([{ ...t, status: "COMPLETED" }]));
    const visitor = await openQueue();
    api.queue.setAlerts.mockResolvedValueOnce(refused(409, "ENTRY_NOT_ACTIVE", "This visit has ended."));

    await visitor.setTicketAlerts(t.id, false);
    expect(visitor.getState().ticketAlertsError).toEqual({ entryId: t.id, message: "This visit has ended." });
    await vi.waitFor(() => expect(activeTickets(visitor.getState().entries)).toEqual([]));
    expect(api.queue.my).toHaveBeenCalledTimes(2);
  });

  it("re-reads the tickets after a lost answer, so a change that was stored shows", async () => {
    const t = ticket({ smsConsent: true });
    api.queue.my.mockResolvedValueOnce(mine([t])).mockResolvedValue(mine([{ ...t, smsConsent: false }]));
    const visitor = await openQueue();
    api.queue.setAlerts.mockRejectedValueOnce(new TypeError("Network request failed"));

    await visitor.setTicketAlerts(t.id, false);
    expect(visitor.getState().ticketAlertsError).toEqual({
      entryId: t.id,
      message: "No connection. Check your internet and try again.",
    });
    await vi.waitFor(() => expect(visitor.getState().entries[0]?.smsConsent).toBe(false));
    expect(api.queue.my).toHaveBeenCalledTimes(2);
  });

  it("makes one change at a time: a tap while one is on its way sends nothing", async () => {
    const a = ticket({ smsConsent: true });
    const b = ticket({ smsConsent: true, locationId: "loc-2" });
    api.queue.my.mockResolvedValue(mine([a, b]));
    const visitor = await openQueue();
    const pending = later<ApiResult<{ entry: { id: string; smsConsent: boolean } }>>();
    api.queue.setAlerts.mockReturnValueOnce(pending.promise);

    const first = visitor.setTicketAlerts(a.id, false);
    expect(visitor.getState().ticketAlerts).toEqual({ entryId: a.id, smsConsent: false });
    await visitor.setTicketAlerts(b.id, false);
    await visitor.setTicketAlerts(a.id, true);
    expect(api.queue.setAlerts).toHaveBeenCalledTimes(1);

    pending.resolve(ok({ entry: { id: a.id, smsConsent: false } }));
    await first;
    expect(visitor.getState().ticketAlerts).toBeNull();
  });

  // QM-223: turning a ticket's alerts on needs a verified phone; the refusal offers the Profile tab.
  it("offers Profile when turning a ticket's alerts on is refused for an unverified phone", async () => {
    const t = ticket({ smsConsent: false });
    api.queue.my.mockResolvedValue(mine([t]));
    const visitor = await openQueue();
    const message = "Verify your phone on the Profile tab to get text alerts.";
    api.queue.setAlerts.mockResolvedValueOnce(refused(409, "PHONE_NOT_VERIFIED", message));

    await visitor.setTicketAlerts(t.id, true);
    expect(visitor.getState().ticketAlertsError).toEqual({ entryId: t.id, message, toProfile: true });
    expect(visitor.getState().entries[0]?.smsConsent).toBe(false);
  });

  it("hides the switch's way to turn alerts on once the API says SMS isn't configured", async () => {
    const t = ticket({ smsConsent: false });
    api.queue.my.mockResolvedValue(mine([t]));
    const visitor = await openQueue();
    await visitor.loadAlerts();
    expect(visitor.getState().smsAlerts).toBe(true);
    api.queue.setAlerts.mockResolvedValueOnce(refused(409, "SMS_NOT_CONFIGURED", "Text alerts aren't available yet."));

    await visitor.setTicketAlerts(t.id, true);
    expect(visitor.getState()).toMatchObject({
      smsAlerts: false,
      ticketAlerts: null,
      ticketAlertsError: { entryId: t.id, message: "Text alerts aren't available yet." },
    });
    expect(visitor.getState().entries[0]?.smsConsent).toBe(false);
  });
});
