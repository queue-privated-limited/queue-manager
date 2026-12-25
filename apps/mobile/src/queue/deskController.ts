/**
 * The operator desk's controller (QM-191): everything the desk does between its buttons and the
 * API, apart from the screen. It owns the locations and the one selected, that location's queue,
 * which answers may still show (the latest-request guard, QM-32, and the desk selection, QM-153),
 * the access-lost check (QM-67, QM-149), the walk-in form and its idempotency key (QM-65), the
 * Undo offer (QM-64, QM-95), the walk-in codes (QM-215) and the verbs: call next, move a token, undo,
 * issue a walk-in, send and check its code, turn its alerts off (QM-227).
 *
 * Plain module (no React or React Native) so it can be tested on its own: the screen reads its
 * state through `subscribe` and `getState` (see useDeskController) and renders it.
 */
import {
  isWaitingStatus,
  type DeskTargetStatus,
  type MissedEntry,
  type Placement,
  type QueueEntryDto,
  type ServiceLocationDto,
  PHONE_RESEND_COOLDOWN_SECONDS,
  PhoneVerifyCheckRequestSchema,
} from "@qm/shared";
import { refusalMessage, type ApiClient, type ApiRefusal } from "../api/qmApi";
import { alertChannel, loadProfile, walkInAlertsAvailable } from "../clinic/clinicProfile";
import type { AlertChannel } from "./alertCopy";
import type { ReviewStatus } from "../clinic/reviewBanner";
import {
  accessLostBannerVisible,
  accessLostMessage,
  accessLostOutcome,
  deskRefusalMessage,
  nextSelectedLocationId,
  type AccessLostBanner,
  type AccessLostOutcome,
} from "./accessLost";
import { chimeQuiet, createArrivalWatch, type ArrivalReadCause } from "./arrivals";
import { boardEntry } from "./boardEntry";
import { createDeskSelection } from "./deskSelection";
import type { DeskShortcut } from "./deskShortcuts";
import { undoAnchor, undoFor, UNDO_SECONDS, type UndoAnchor } from "./deskUndo";
import { createLatestRequestGuard } from "./latestRequest";
import { liveQueueState, type LiveQueueState } from "./liveQueueState";
import type { LiveRefresh } from "./liveSync";
import { buildWalkInRequest, createWalkInKey, walkInConfirmation, type WalkInForm } from "./walkIn";
import {
  CODE_FORMAT_ERROR,
  CODE_OFFLINE,
  CODE_SENT_TEXT,
  codeAlreadySent,
  codeRefusal,
  NO_CODE,
  ticketChanged,
  type WalkInCode,
} from "./walkInCode";

export type UndoOffer = {
  entryId: string;
  tokenNumber: number;
  /** The status the entry is in now; Undo moves it from there to `target`. */
  status: QueueEntryDto["status"];
  target: DeskTargetStatus;
  message: string;
  /** QM-95: where in the list the action was taken; the bar is drawn there (see undoSlot). */
  anchor: UndoAnchor;
};

export type DeskState = {
  /** Until the first load of the operator's locations settles. */
  loading: boolean;
  locations: ServiceLocationDto[];
  /** QM-138: the clinic's review status from /auth/me; until read, the approved wording. */
  reviewStatus: ReviewStatus;
  /**
   * QM-215: walk-in alerts can be turned on (GET /auth/me `alerts.walkIn`); until read, they can't,
   * so the switch stays hidden and no consent is sent (QM-212).
   */
  smsAlerts: boolean;
  /** QM-222: the one text channel alerts use (GET /auth/me), for the walk-in form's copy; null until read or when it says none. */
  alertChannel: AlertChannel;
  selectedLocationId: string | null;
  entries: QueueEntryDto[];
  missed: MissedEntry[];
  /** Live-queue load state, separate from form errors, so "empty" shows only after a load (QM-32). */
  queueLoaded: boolean;
  queueError: string | null;
  refreshing: boolean;
  callingNext: boolean;
  /** The rows whose status change, or the queue read after it, is running: one item per request (QM-236). */
  updatingEntryIds: readonly string[];
  notesByEntryId: Record<string, string>;
  undo: UndoOffer | null;
  confirmRemoveId: string | null;
  /** The desk's own error line (locations, call next, status changes). */
  error: string | null;
  accessLost: { banner: AccessLostBanner; message: string } | null;
  walkIn: WalkInForm;
  submitting: boolean;
  /** QM-65: the token already issued today to the phone just entered. */
  duplicatePhone: { tokenNumber: number } | null;
  /** Intake errors show next to the form, which sits below the whole queue on a phone. */
  intakeError: string | null;
  issued: { entryId: string; tokenNumber: number; patientName: string; positionAhead: number } | null;
  /** QM-215: codes asked for at this location, by entry id. */
  walkInCodes: Record<string, WalkInCode>;
  /** QM-227: the walk-in whose alerts staff are being asked to confirm turning off. */
  alertsOff: { entryId: string; busy: boolean; error: string | null } | null;
  /**
   * QM-156: a token issued after the operator switched location, confirmed on the new one by a note
   * naming where it was issued. Shown only at `shownAt`, until dismissed, the next submission or the
   * operator's next pick.
   */
  issuedElsewhere: { text: string; shownAt: string } | null;
};

/** The shortcuts that act on the queue; the screen handles the rest (help, chime, focus). */
export type DeskQueueShortcut = Extract<DeskShortcut, "callNext" | "refresh" | "start" | "complete" | "noShow" | "undo">;

export type DeskDeps = {
  api: Pick<ApiClient, "queue" | "me">;
  signedIn: boolean;
  /** Read out to screen readers. */
  announce: (message: string) => void;
  /** QM-73: the new-arrival chime, on the web only. */
  chime: { play(): unknown } | null;
};

const EMPTY_WALK_IN: WalkInForm = { patientName: "", phoneNumber: "", ageText: "", gender: null, smsConsent: false };

const INITIAL: DeskState = {
  loading: true,
  locations: [],
  reviewStatus: undefined,
  smsAlerts: false,
  alertChannel: null,
  selectedLocationId: null,
  entries: [],
  missed: [],
  queueLoaded: false,
  queueError: null,
  refreshing: false,
  callingNext: false,
  updatingEntryIds: [],
  notesByEntryId: {},
  undo: null,
  confirmRemoveId: null,
  error: null,
  accessLost: null,
  walkIn: EMPTY_WALK_IN,
  submitting: false,
  duplicatePhone: null,
  intakeError: null,
  issued: null,
  walkInCodes: {},
  alertsOff: null,
  issuedElsewhere: null,
};

/** A desk refusal's code and message, with the fallback when the API gave no message. */
function deskRefusal(refusal: ApiRefusal, fallback: string): { code: string | null; message: string } {
  return { code: refusal.code, message: refusalMessage(refusal, fallback) };
}

/** The token already issued to this phone today, when a walk-in is refused as `DUPLICATE_PHONE` (QM-65). */
function duplicatePhoneToken(refusal: ApiRefusal): number | null {
  if (refusal.code !== "DUPLICATE_PHONE") return null;
  const token = (refusal.details as { tokenNumber?: unknown } | undefined)?.tokenNumber;
  return typeof token === "number" ? token : null;
}

/** The access-lost line, while it shows: until the operator picks another location or the lost one is theirs again. */
export function accessLostNote(state: Pick<DeskState, "accessLost" | "selectedLocationId" | "locations">): string | null {
  const { accessLost } = state;
  return accessLost &&
    accessLostBannerVisible(accessLost.banner, state.selectedLocationId, state.locations.map((l) => l.id))
    ? accessLost.message
    : null;
}

/** The QM-156 note, at the location it was shown at only. */
export function issuedElsewhereText(state: Pick<DeskState, "issuedElsewhere" | "selectedLocationId">): string | null {
  const { issuedElsewhere } = state;
  return issuedElsewhere && issuedElsewhere.shownAt === state.selectedLocationId ? issuedElsewhere.text : null;
}

/** Which of the live queue's states the desk shows: loading, error, empty or the list. */
export function deskQueueState(state: Pick<DeskState, "queueLoaded" | "queueError" | "entries">): LiveQueueState {
  return liveQueueState({ loaded: state.queueLoaded, error: state.queueError, count: state.entries.length });
}

/** QM-98: a queue that couldn't load already says so, so the live-sync banner stays quiet. */
export function deskLoadErrorShown(state: Pick<DeskState, "queueError">): boolean {
  return state.queueError !== null;
}

/** A listed walk-in whose visitor agreed to alerts and hasn't had them turned off: only it has phoneConfirmed. */
function holdsConsent(entries: readonly QueueEntryDto[], entryId: string): boolean {
  return entries.some((e) => e.id === entryId && e.phoneConfirmed !== undefined);
}

export function createDeskController(initialDeps: DeskDeps) {
  let deps = initialDeps;
  let state = INITIAL;
  const listeners = new Set<() => void>();
  // Only the newest live-queue request may update state (polls, refreshes and location switches
  // overlap); older responses are dropped.
  const queueRequests = createLatestRequestGuard();
  // The newest of them at the selected location: one it overtook ends with it (QM-236).
  let newestLoad: { locationId: string; done: Promise<void> } | null = null;
  // QM-153: a desk action's result, or the access check's line, shows only at the location it was
  // started at.
  const selection = createDeskSelection();
  // What this desk has seen at the location and its own walk-ins, so only visitors who just joined
  // chime (QM-73).
  const arrivalWatch = createArrivalWatch();
  // The desk's own requests in flight: a key press does nothing meanwhile, so a quick double press
  // never calls twice.
  const deskRequests = { inFlight: 0 };
  // The desk's own walk-ins in flight and when the last one settled. The stream's event for a
  // walk-in can arrive before its response names the entry, so the chime stays quiet meanwhile.
  const walkInRequests = { inFlight: 0, lastSettledAt: null as number | null };
  // QM-65: one idempotency key per submission, reused by its retries.
  let walkInKey: string | null = null;
  let undoTimer: ReturnType<typeof setTimeout> | null = null;

  function set(patch: Partial<DeskState>) {
    let next = { ...state, ...patch };
    // The access-lost line goes once it would no longer show.
    if (next.accessLost && accessLostNote(next) === null) next = { ...next, accessLost: null };
    // QM-227: so does the alerts question, once its row is gone or its alerts are off.
    const { alertsOff } = next;
    if (alertsOff && !alertsOff.busy && !holdsConsent(next.entries, alertsOff.entryId)) next = { ...next, alertsOff: null };
    state = next;
    for (const listener of listeners) listener();
  }

  function beginDeskRequest(walkIn = false) {
    deskRequests.inFlight += 1;
    if (walkIn) walkInRequests.inFlight += 1;
    return () => {
      deskRequests.inFlight -= 1;
      if (!walkIn) return;
      walkInRequests.inFlight -= 1;
      walkInRequests.lastSettledAt = Date.now();
    };
  }

  function clearUndoTimer() {
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = null;
  }

  /**
   * The selection moves (the operator's pick, the first load, or a reload replacing a lost
   * location). A different location starts unloaded, so it shows "loading", not "empty"; answers
   * still in flight for the last one are dropped; what the desk saw there is forgotten (QM-73); its
   * queue and today's no-shows go, so no Bring back acts on another location's token (QM-199); and
   * the Undo offer, a pending removal or alerts question, the issued card, its codes and the walk-in's key belong to the
   * last one.
   */
  function select(id: string | null) {
    if (id === state.selectedLocationId) return;
    selection.follow(id);
    walkInKey = null;
    clearUndoTimer();
    arrivalWatch.reset();
    queueRequests.invalidate();
    newestLoad = null;
    set({
      selectedLocationId: id,
      duplicatePhone: null,
      intakeError: null,
      issued: null,
      walkInCodes: {},
      alertsOff: null,
      queueLoaded: false,
      queueError: null,
      entries: [],
      missed: [],
      undo: null,
      confirmRemoveId: null,
    });
    if (id) void loadLiveQueue(id);
  }

  // QM-138: read on every location load and on pull-to-refresh, so an approval or suspension
  // shows without reopening the desk. QM-215: so is whether walk-in alerts can be turned on; a
  // failed re-read keeps what was last read (the API stores no consent it can't use).
  // QM-222: and the channel alerts go out on, which the walk-in form's copy names.
  async function loadReviewStatus() {
    const profile = await loadProfile(deps.api);
    if (profile) {
      set({
        reviewStatus: profile.user.organizationReviewStatus,
        smsAlerts: walkInAlertsAvailable(profile),
        alertChannel: alertChannel(profile),
      });
    }
  }

  /** Resolves to the reloaded list, or null when it could not be loaded. */
  async function loadLocations(): Promise<ServiceLocationDto[] | null> {
    if (!deps.signedIn) {
      set({ loading: false });
      return null;
    }
    set({ error: null });
    void loadReviewStatus();
    try {
      const res = await deps.api.queue.staffLocations();
      if (!res.ok) {
        set({ error: refusalMessage(res, "Unable to load assigned locations.") });
        return null;
      }
      const list = res.data.locations;
      set({ locations: list });
      select(nextSelectedLocationId(state.selectedLocationId, list.map((l) => l.id)));
      return list;
    } catch {
      set({ error: "Network error while loading assigned locations." });
      return null;
    } finally {
      set({ loading: false });
    }
  }

  /**
   * Resolves once the queue shown is as new as this read: when a newer read overtakes it, its own
   * answer is dropped and it waits for that one, so a row isn't freed with its old status still
   * showing (QM-236). After a location switch it waits for nothing there.
   * `cause` tells the new-arrival chime why the queue is re-read (QM-73); see ArrivalReadCause.
   */
  function loadLiveQueue(locationId: string, cause: ArrivalReadCause = "desk"): Promise<void> {
    if (!deps.signedIn) return Promise.resolve();
    const request = queueRequests.start();
    const done = readLiveQueue(locationId, cause, request).then(() =>
      queueRequests.isCurrent(request) || newestLoad?.locationId !== locationId ? undefined : newestLoad.done,
    );
    newestLoad = { locationId, done };
    return done;
  }

  async function readLiveQueue(locationId: string, cause: ArrivalReadCause, request: number) {
    arrivalWatch.readStarted(cause);
    // queueError is cleared only on success, so a persistent failure doesn't flash a spinner or
    // re-announce the alert on every poll.
    try {
      const res = await deps.api.queue.live(locationId);
      if (!res.ok) {
        const message = refusalMessage(res, "Unable to load live queue.");
        if (queueRequests.isCurrent(request)) set({ queueError: message });
        return;
      }
      if (!queueRequests.isCurrent(request)) return;
      const { entries, missed, serverTime, location: fresh } = res.data;
      // QM-73: chime for visitors who joined since the last read. A first load or another location
      // only records what is there.
      const arrivals = arrivalWatch.readLanded(locationId, entries, missed, serverTime);
      if (arrivals.length > 0 && !chimeQuiet(Date.now(), walkInRequests)) {
        deps.chime?.play();
        const tokens = arrivals.map((e) => e.tokenNumber).sort((a, b) => a - b);
        deps.announce(
          tokens.length === 1 ? `New visitor: token ${tokens[0]}.` : `New visitors: tokens ${tokens.join(", ")}.`,
        );
      }
      set({
        entries,
        missed,
        // QM-67: another desk or the Clinic tab may have closed or reopened the day.
        locations: state.locations.map((l) => (l.id === fresh.id ? fresh : l)),
        queueLoaded: true,
        queueError: null,
      });
    } catch {
      if (queueRequests.isCurrent(request)) set({ queueError: "Network error while loading live queue." });
    }
  }

  /**
   * QM-67: the server refused this location while the desk was open. Reload what the operator may
   * still run. Only if that confirms the location is gone does sync stop: another location takes
   * over, or the empty state shows, with a line saying why.
   */
  async function handleAccessLost(): Promise<AccessLostOutcome> {
    const lostId = state.selectedLocationId;
    if (!lostId) return "retry";
    const check = selection.start(lostId);
    const lostName = state.locations.find((l) => l.id === lostId)?.name;
    const reloaded = await loadLocations();
    const assignedIds = reloaded?.map((l) => l.id) ?? null;
    const outcome = accessLostOutcome(lostId, assignedIds);
    // If the operator picked another location meanwhile, the line would land on that one.
    if (outcome === "stop" && selection.notPickedSince(check)) {
      set({
        accessLost: {
          banner: { lostId, shownFor: nextSelectedLocationId(lostId, assignedIds ?? []) },
          message: accessLostMessage(lostName),
        },
      });
    }
    return outcome;
  }

  function showUndo(next: UndoOffer | null) {
    clearUndoTimer();
    set({ undo: next });
    if (next) {
      undoTimer = setTimeout(() => set({ undo: null }), UNDO_SECONDS * 1000);
      deps.announce(`${next.message} Undo available for ${UNDO_SECONDS} seconds.`);
    }
  }

  /** Drops the Undo offer only if it's for this entry: acting on another token keeps it. */
  function dropUndoFor(entryId: string) {
    if (state.undo?.entryId !== entryId) return;
    clearUndoTimer();
    set({ undo: null });
  }

  async function setStatus(
    entry: { id: string; tokenNumber: number; status: QueueEntryDto["status"] },
    status: DeskTargetStatus,
    options: { reason?: string; isUndo?: boolean; placement?: Placement } = {},
  ) {
    const locationId = state.selectedLocationId;
    if (!deps.signedIn || !locationId) return;
    const entryId = entry.id;
    const anchor = undoAnchor(state.entries.map((e) => e.id), entryId);
    const at = selection.start(locationId);
    set({ error: null, updatingEntryIds: [...state.updatingEntryIds, entryId] });
    const endDeskRequest = beginDeskRequest();
    try {
      const note = state.notesByEntryId[entryId]?.trim();
      const res = await deps.api.queue.setStatus(entryId, {
        status,
        ...(status === "COMPLETED" && note ? { notes: note } : {}),
        ...(options.reason ? { reason: options.reason } : {}),
        ...(options.placement ? { placement: options.placement } : {}),
        // The status this desk saw: if another desk moved the entry since, nothing changes.
        expectedStatus: entry.status,
      });
      if (!res.ok) {
        const err = deskRefusal(res, "Could not update token status.");
        const message =
          err.code === "STATUS_CHANGED"
            ? `Token ${entry.tokenNumber} changed at another desk${options.isUndo ? "; nothing was undone" : ""}. The queue has been refreshed.`
            : await deskRefusalMessage(res.status, err, selection.checkWhileCurrent(at, handleAccessLost));
        if (!selection.isCurrent(at)) return;
        set({ error: message });
        if (err.code === "STATUS_CHANGED" || err.code === "BRING_BACK_WINDOW_PASSED") {
          await loadLiveQueue(locationId);
        }
        return;
      }
      const notesLeft = { ...state.notesByEntryId };
      delete notesLeft[entryId];
      set({ notesByEntryId: notesLeft });
      // The Undo offer and the queue belong to the location the change was made at.
      if (!selection.isCurrent(at)) return;
      set({ confirmRemoveId: null });
      const offer = options.isUndo ? null : undoFor(entry.status, status, entry.tokenNumber);
      // The entry is now in `status`; Undo moves it from there to offer.target.
      if (offer) showUndo({ entryId, tokenNumber: entry.tokenNumber, status: status as QueueEntryDto["status"], ...offer, anchor });
      // An undo's own bar stays until its refresh is in, so focus goes from it to a row that is there (QM-210).
      else if (!options.isUndo) dropUndoFor(entryId);
      await loadLiveQueue(locationId);
    } catch {
      if (selection.isCurrent(at)) set({ error: "Network error while updating token status." });
    } finally {
      endDeskRequest();
      // Only this request's own mark: other rows' may still be running.
      const own = state.updatingEntryIds.indexOf(entryId);
      set({ updatingEntryIds: state.updatingEntryIds.filter((_, i) => i !== own) });
      // An undo's bar stays up (with its spinner) until the request settles, then goes.
      if (options.isUndo) dropUndoFor(entryId);
    }
  }

  async function callNext() {
    const locationId = state.selectedLocationId;
    if (!deps.signedIn || !locationId) return;
    const at = selection.start(locationId);
    set({ error: null, callingNext: true });
    const endDeskRequest = beginDeskRequest();
    try {
      const res = await deps.api.queue.callNext(locationId);
      if (!res.ok) {
        const message = await deskRefusalMessage(
          res.status,
          deskRefusal(res, "Could not call next token."),
          selection.checkWhileCurrent(at, handleAccessLost),
        );
        if (selection.isCurrent(at)) set({ error: message });
        return;
      }
      if (selection.isCurrent(at)) await loadLiveQueue(locationId);
    } catch {
      if (selection.isCurrent(at)) set({ error: "Network error while calling next token." });
    } finally {
      endDeskRequest();
      set({ callingNext: false });
    }
  }

  function undo(offer: UndoOffer) {
    // Keep the bar up while the undo is in flight; stop it timing out underneath.
    clearUndoTimer();
    return setStatus({ id: offer.entryId, tokenNumber: offer.tokenNumber, status: offer.status }, offer.target, {
      isUndo: true,
    });
  }

  async function refresh() {
    set({ refreshing: true });
    try {
      if (state.selectedLocationId) {
        void loadReviewStatus();
        await loadLiveQueue(state.selectedLocationId);
      } else {
        await loadLocations();
      }
    } finally {
      set({ refreshing: false });
    }
  }

  function setCode(entryId: string, patch: Partial<WalkInCode> | null) {
    const walkInCodes = { ...state.walkInCodes };
    if (patch) walkInCodes[entryId] = { ...(walkInCodes[entryId] ?? NO_CODE), ...patch };
    else delete walkInCodes[entryId];
    set({ walkInCodes });
  }

  /** QM-227: the ticket is listed and its alerts are off. */
  const alertsTurnedOff = (entryId: string) =>
    state.entries.some((e) => e.id === entryId) && !holdsConsent(state.entries, entryId);

  /**
   * One request of a ticket's code (QM-215): one at a time per ticket, its answer shown only at the
   * location it was made at. A refusal shows on the ticket; when it means the ticket changed at
   * another desk, its panel goes, so the desk's own error line says why, and the queue is re-read. True when the API accepted it.
   */
  async function codeRequest(
    entryId: string,
    busy: "send" | "check",
    send: () => Promise<{ ok: true } | ApiRefusal>,
    fallback: string,
  ): Promise<boolean> {
    const locationId = state.selectedLocationId;
    if (!deps.signedIn || !locationId) return false;
    const at = selection.start(locationId);
    setCode(entryId, { busy, error: null });
    try {
      const res = await send();
      if (!selection.isCurrent(at)) return false;
      if (res.ok) return true;
      const message = await deskRefusalMessage(
        res.status,
        { code: res.code, message: codeRefusal(res, fallback) },
        selection.checkWhileCurrent(at, handleAccessLost),
      );
      if (!selection.isCurrent(at)) return false;
      if (ticketChanged(res.code)) {
        setCode(entryId, null);
        // This desk already shows it: the operator turned them off while the request was on its way.
        if (res.code === "WALK_IN_ALERTS_OFF" && alertsTurnedOff(entryId)) return false;
        set({ error: message });
        await loadLiveQueue(locationId);
        return false;
      }
      setCode(entryId, { error: message, ...(busy === "send" ? codeAlreadySent(res, Date.now()) : null) });
      return false;
    } catch {
      if (selection.isCurrent(at)) setCode(entryId, { error: CODE_OFFLINE });
      return false;
    } finally {
      if (selection.isCurrent(at) && state.walkInCodes[entryId]) setCode(entryId, { busy: null });
    }
  }

  /** Texts the walk-in's phone a code, or another one once the resend wait is over. */
  async function sendWalkInCode(entry: { id: string }) {
    const current = state.walkInCodes[entry.id] ?? NO_CODE;
    if (current.busy || Date.now() < current.resendAt) return;
    if (await codeRequest(entry.id, "send", () => deps.api.queue.startWalkInCode(entry.id), "Couldn't send a code.")) {
      setCode(entry.id, { sent: true, code: "", resendAt: Date.now() + PHONE_RESEND_COOLDOWN_SECONDS * 1000 });
      deps.announce(CODE_SENT_TEXT);
    }
  }

  /** Checks the code the visitor read out; on success this ticket gets alerts. True when confirmed. */
  async function checkWalkInCode(entry: { id: string; tokenNumber: number }): Promise<boolean> {
    const current = state.walkInCodes[entry.id];
    if (!current || current.busy) return false;
    const body = PhoneVerifyCheckRequestSchema.safeParse({ code: current.code.trim() });
    if (!body.success) {
      setCode(entry.id, { error: CODE_FORMAT_ERROR });
      return false;
    }
    const check = () => deps.api.queue.checkWalkInCode(entry.id, body.data);
    if (!(await codeRequest(entry.id, "check", check, "Couldn't check the code."))) return false;
    // QM-227: the API holds this answer back, so alerts may have been turned off since it confirmed.
    if (alertsTurnedOff(entry.id)) {
      setCode(entry.id, null);
      return false;
    }
    // Before the re-read, which can fail: the panel must not offer another code meanwhile.
    set({ entries: state.entries.map((e) => (e.id === entry.id ? { ...e, phoneConfirmed: true } : e)) });
    setCode(entry.id, null);
    deps.announce(`Phone confirmed for token ${entry.tokenNumber}. They'll get turn alerts.`);
    if (state.selectedLocationId) await loadLiveQueue(state.selectedLocationId);
    return true;
  }

  /**
   * Turns a walk-in's alerts off once staff confirmed it (QM-227). A failure shows in the question,
   * which stays open to try again; when the ticket is gone, the desk's error line says so. True when
   * off, without waiting for the re-read, so the screen can move focus as the buttons go.
   */
  async function turnOffAlerts(entry: { id: string; tokenNumber: number }): Promise<boolean> {
    const locationId = state.selectedLocationId;
    if (!deps.signedIn || !locationId || state.alertsOff?.busy) return false;
    const at = selection.start(locationId);
    const ask = (error: string | null, busy = false) => set({ alertsOff: { entryId: entry.id, busy, error } });
    ask(null, true);
    try {
      const res = await deps.api.queue.turnOffWalkInAlerts(entry.id);
      if (!selection.isCurrent(at)) return false;
      if (!res.ok) {
        const message = await deskRefusalMessage(
          res.status,
          deskRefusal(res, "Couldn't turn alerts off."),
          selection.checkWhileCurrent(at, handleAccessLost),
        );
        if (!selection.isCurrent(at)) return false;
        if (!ticketChanged(res.code)) {
          ask(message);
          return false;
        }
        set({ alertsOff: null, error: message });
        await loadLiveQueue(locationId);
        return false;
      }
    } catch {
      if (selection.isCurrent(at)) ask(CODE_OFFLINE);
      return false;
    }
    // Before the re-read, which can fail: the row must not go on saying alerts are on.
    set({
      alertsOff: null,
      entries: state.entries.map((e) => (e.id === entry.id ? { ...e, phoneConfirmed: undefined } : e)),
    });
    setCode(entry.id, null);
    deps.announce(`Turn alerts are off for token ${entry.tokenNumber}.`);
    void loadLiveQueue(locationId);
    return true;
  }

  async function submitWalkIn(allowDuplicatePhone = false) {
    const locationId = state.selectedLocationId;
    if (!deps.signedIn || !locationId) return;
    // The card is for the last patient; a new submission must not leave it looking current.
    set({ issued: null, issuedElsewhere: null });
    walkInKey ??= createWalkInKey();
    // QM-212: no consent while the alerts switch is hidden.
    const form = { ...state.walkIn, smsConsent: state.walkIn.smsConsent && state.smsAlerts };
    const request = buildWalkInRequest(locationId, form, walkInKey, allowDuplicatePhone);
    if (!request.ok) {
      set({ intakeError: request.error });
      return;
    }

    const at = selection.start(locationId);
    set({ intakeError: null, duplicatePhone: null, submitting: true });
    const endDeskRequest = beginDeskRequest(true);
    try {
      const res = await deps.api.queue.walkIn(request.body);
      if (!res.ok) {
        const duplicateOf = duplicatePhoneToken(res);
        if (duplicateOf !== null) {
          if (selection.isCurrent(at)) set({ duplicatePhone: { tokenNumber: duplicateOf } });
          return;
        }
        const message = await deskRefusalMessage(
          res.status,
          deskRefusal(res, "Could not add walk-in patient."),
          selection.checkWhileCurrent(at, handleAccessLost),
        );
        if (selection.isCurrent(at)) set({ intakeError: message });
        return;
      }
      const { entry } = res.data;
      // The patient has a token either way, so the form is cleared (a new submission, with a new
      // key) and the token announced. The card and the queue reload belong to the location it was
      // issued at (QM-153); after a switch, the new location shows a note naming that location
      // instead (QM-156).
      const current = selection.isCurrent(at);
      walkInKey = null;
      set({ walkIn: EMPTY_WALK_IN, duplicatePhone: null, intakeError: null });
      const confirmation = walkInConfirmation(
        { tokenNumber: entry.tokenNumber, patientName: request.body.patientName },
        at.locationId,
        current,
        state.locations,
      );
      deps.announce(confirmation.announcement);
      if (confirmation.note !== null) {
        const shownAt = selection.selectedId();
        if (shownAt) set({ issuedElsewhere: { text: confirmation.note, shownAt } });
        return;
      }
      arrivalWatch.addOwn(entry.id);
      set({
        issued: {
          entryId: entry.id,
          tokenNumber: entry.tokenNumber,
          patientName: entry.patientName ?? request.body.patientName,
          positionAhead: entry.positionAhead,
        },
      });
      await loadLiveQueue(locationId);
    } catch {
      // The key is kept, so pressing Issue token again returns this same token if it was created.
      // At another location the key is a new one, so that advice would be wrong there.
      if (selection.isCurrent(at)) {
        set({
          intakeError:
            "Network error while adding walk-in. Press Issue token again without changing the form: if the token was created, you'll get the same one.",
        });
      }
    } finally {
      endDeskRequest();
      set({ submitting: false });
    }
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState(): DeskState {
      return state;
    },
    /** The session, API client and announcer the screen has now. */
    setDeps(next: Partial<DeskDeps>) {
      deps = { ...deps, ...next };
    },
    /**
     * The screen went: the Undo offer's timer stops, and an answer still in flight is no longer read
     * out or chimed. A remount (React's strict mode) restores both through setDeps.
     */
    dispose() {
      clearUndoTimer();
      deps = { ...deps, announce: () => undefined, chime: null };
    },
    loadLocations,
    handleAccessLost,

    /** The operator picks a location: what is still in flight, and the error shown, were for the last one. */
    pickLocation(id: string) {
      if (id !== state.selectedLocationId) set({ error: null });
      // Cleared before the pick, so a walk-in answered right after it keeps its note (QM-156).
      set({ issuedElsewhere: null });
      selection.pick(id);
      select(id);
    },

    /**
     * What live sync re-reads. An event that absorbed a catch-up re-read is read as a catch-up, with
     * no chime. Called with nothing, it is the desk's own reload.
     */
    refreshFromSync(sync?: LiveRefresh): Promise<void> | undefined {
      if (!state.selectedLocationId) return undefined;
      const cause: ArrivalReadCause = !sync
        ? "desk"
        : sync.cause === "event" && !sync.catchUp
          ? "event"
          : "catchUp";
      return loadLiveQueue(state.selectedLocationId, cause);
    },

    /**
     * Close day or Reopen changed a location (QM-67). One that lands after a switch reloads
     * nothing: only the location selected now may show its queue (QM-153).
     */
    dayChanged(updated: ServiceLocationDto) {
      set({ locations: state.locations.map((l) => (l.id === updated.id ? updated : l)) });
      if (selection.isSelected(updated.id)) void loadLiveQueue(updated.id);
    },

    refresh,
    callNext,
    /** Moves a token (Start, Complete, No-show, Remove, Bring back); offers Undo where there is one. */
    setStatus,
    undo,

    /**
     * QM-73: the keyboard shortcuts that act on the queue do what their buttons do, and nothing
     * where the button is missing or busy (a desk request in flight: a quick double press never
     * calls twice). The result is announced.
     */
    shortcut(shortcut: DeskQueueShortcut) {
      const busy = deskRequests.inFlight > 0;
      const loaded = state.queueLoaded && Boolean(state.selectedLocationId);
      switch (shortcut) {
        case "refresh":
          if (!state.refreshing) {
            deps.announce("Refreshing the queue.");
            void refresh();
          }
          return;
        case "callNext":
          if (loaded && !state.callingNext && !busy) {
            deps.announce("Calling the next token.");
            void callNext();
          }
          return;
      }
      if (!loaded || busy) return;
      // The rest act on a token; the result is announced with its Undo offer.
      const byToken = (a: QueueEntryDto, b: QueueEntryDto) => a.tokenNumber - b.tokenNumber;
      const { entry: onBoard, serving } = boardEntry(state.entries);
      switch (shortcut) {
        case "start": {
          const next = state.entries.filter((e) => isWaitingStatus(e.status)).sort(byToken)[0];
          if (next) void setStatus(next, "IN_PROGRESS");
          else deps.announce("No one is waiting.");
          return;
        }
        case "complete":
          if (onBoard && serving) void setStatus(onBoard, "COMPLETED");
          else deps.announce("No token is being served.");
          return;
        case "noShow":
          if (onBoard) void setStatus(onBoard, "NO_SHOW");
          else deps.announce("No token on the board.");
          return;
        case "undo":
          if (state.undo) void undo(state.undo);
          else deps.announce("Nothing to undo.");
          return;
      }
    },

    editWalkIn(patch: Partial<WalkInForm>) {
      const walkIn = { ...state.walkIn, ...patch };
      const changed = (Object.keys(walkIn) as (keyof WalkInForm)[]).some((k) => walkIn[k] !== state.walkIn[k]);
      if (!changed) return;
      // An edited form is a new submission.
      walkInKey = null;
      set({ walkIn, duplicatePhone: null, intakeError: null });
    },
    submitWalkIn,
    sendWalkInCode,
    checkWalkInCode,
    editWalkInCode(entryId: string, code: string) {
      setCode(entryId, { code, error: null });
    },
    askAlertsOff(entryId: string) {
      if (!state.alertsOff?.busy) set({ alertsOff: { entryId, busy: false, error: null }, confirmRemoveId: null });
    },
    keepAlerts() {
      if (!state.alertsOff?.busy) set({ alertsOff: null });
    },
    turnOffAlerts,
    dismissDuplicatePhone() {
      set({ duplicatePhone: null });
    },
    dismissIssuedElsewhere() {
      set({ issuedElsewhere: null });
    },
    setNote(entryId: string, text: string) {
      set({ notesByEntryId: { ...state.notesByEntryId, [entryId]: text } });
    },
    askRemove(entryId: string) {
      set({ confirmRemoveId: entryId, ...(state.alertsOff?.busy ? null : { alertsOff: null }) });
    },
    keepEntry() {
      set({ confirmRemoveId: null });
    },
  };
}

export type DeskController = ReturnType<typeof createDeskController>;
