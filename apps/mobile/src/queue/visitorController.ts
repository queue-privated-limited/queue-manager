/**
 * The visitor's queue controller (QM-191): their tickets and how they change, joining and leaving,
 * apart from the screen. It owns the latest-request guard over the ticket loads (QM-32), which
 * error shows where (QM-74, QM-111), and the announcement of being called or of how a visit ended
 * (QM-63). The called signal (QM-68) follows its tickets, in useVisitorController.
 *
 * Plain module (no React or React Native) so it can be tested on its own: the screen reads its
 * state through `subscribe` and `getState` and renders it.
 */
import { isActiveStatus, MAX_ACTIVE_TICKETS, TicketAlertsErrorCodeSchema, type QueueEntryDto } from "@qm/shared";
import { refusalMessage, type ApiClient } from "../api/qmApi";
import { alertChannel, loadProfile, smsAlertsAvailable } from "../clinic/clinicProfile";
import type { AlertChannel } from "./alertCopy";
import { buildJoinRequest, DEFAULT_ALERTS_ON, joinFailure } from "./joinRequest";
import { createLatestRequestGuard } from "./latestRequest";
import type { LiveRefresh } from "./liveSync";
import { announcement } from "./outcome";
import { eventTouchesClinicList } from "./watchedLocations";

export type VisitorState = {
  /** Until the first load of the visitor's tickets settles. */
  loading: boolean;
  entries: QueueEntryDto[];
  /**
   * `from` says who may clear it: a failed load is cleared by the next load that works, and a
   * failed join or leave stays until the visitor acts again, whatever re-reads run meanwhile.
   */
  error: { from: "load" | "action"; message: string; toProfile?: true } | null;
  joiningId: string | null;
  cancellingId: string | null;
  /** QM-64: leaving loses your place, so it asks first. */
  confirmLeaveId: string | null;
  /** QM-111: a failed leave is reported inside the confirmation, where the visitor is looking. */
  leaveError: { entryId: string; message: string } | null;
  /** QM-74: holding the most tickets allowed is reported beside the Join button that was tapped. */
  joinError: { locationId: string; message: string } | null;
  /** Turn alerts for the next queue joined. */
  alertsOn: boolean;
  /** QM-212: SMS alerts can be turned on (GET /auth/me); until read, or when it can't be, they can't. */
  smsAlerts: boolean;
  /** QM-222: the one text channel alerts use (GET /auth/me), for the copy; null until read or when it says none. */
  alertChannel: AlertChannel;
  /** QM-75: a ticket's alerts change on its way to the API; its switch shows the value asked for. */
  ticketAlerts: { entryId: string; smsConsent: boolean } | null;
  /**
   * QM-75: a failed change is reported beside that ticket's switch, which shows the stored value again.
   * QM-223: `toProfile` when turning alerts on needs the phone verified, on the Profile tab.
   */
  ticketAlertsError: { entryId: string; message: string; toProfile?: true } | null;
};

export type VisitorDeps = {
  api: Pick<ApiClient, "queue" | "me">;
  signedIn: boolean;
  /** Read out to screen readers. */
  announce: (message: string) => void;
  /** The open-clinics list on screen: re-read now, or after a queue update at most every 15 s (QM-102). */
  clinics: { now(): Promise<void>; afterQueueUpdate(): Promise<void> };
};

const INITIAL: VisitorState = {
  loading: true,
  entries: [],
  error: null,
  joiningId: null,
  cancellingId: null,
  confirmLeaveId: null,
  leaveError: null,
  joinError: null,
  alertsOn: DEFAULT_ALERTS_ON,
  smsAlerts: false,
  alertChannel: null,
  ticketAlerts: null,
  ticketAlertsError: null,
};

/**
 * First "people ahead" seen per entry: the ring's starting point (see ringProgress). Kept at
 * module level so it survives tab switches (the view unmounts); it resets on a full reload.
 */
const firstSeenAhead = new Map<string, number>();

/** Where the ring for this ticket started. */
export function firstSeenAheadOf(entry: Pick<QueueEntryDto, "id" | "positionAhead">): number {
  return firstSeenAhead.get(entry.id) ?? entry.positionAhead;
}

function createIdempotencyKey(locationId: string): string {
  return `qm-${locationId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** The visitor's tickets still in the queue. */
export function activeTickets(entries: readonly QueueEntryDto[]): QueueEntryDto[] {
  return entries.filter((e) => isActiveStatus(e.status));
}

/** QM-98: a failed load already says so, so the live-sync banner stays quiet. */
export function visitorLoadErrorShown(state: Pick<VisitorState, "error">): boolean {
  return state.error?.from === "load";
}

/**
 * Whether a ticket's leave confirmation is on screen: the screen shows it for the ticket being
 * confirmed while it waits. A refresh that moved the ticket on (called, say) no longer shows it.
 */
function leaveConfirmShown(state: VisitorState, entryId: string): boolean {
  return (
    !state.loading &&
    state.confirmLeaveId === entryId &&
    state.entries.some((e) => e.id === entryId && isActiveStatus(e.status) && e.status !== "IN_PROGRESS")
  );
}

export function createVisitorController(initialDeps: VisitorDeps) {
  let deps = initialDeps;
  let state = INITIAL;
  const listeners = new Set<() => void>();
  // A join, a leave and the live sync can each start a load; only the newest one's answer is shown.
  const ticketRequests = createLatestRequestGuard();
  // QM-63: the tickets the last announcement was worked out from.
  let announcedFrom: QueueEntryDto[] | null = null;
  // The cap note goes once a ticket ends, however it ends (a leave, the desk, Close day).
  let belowCap = true;

  function set(patch: Partial<VisitorState>) {
    const previous = state;
    let next = { ...state, ...patch };
    const nowBelowCap = activeTickets(next.entries).length < MAX_ACTIVE_TICKETS;
    if (nowBelowCap !== belowCap) {
      belowCap = nowBelowCap;
      if (nowBelowCap) next = { ...next, joinError: null };
    }
    state = next;
    // QM-63: announce being called, and how a visit ended, when a load shows the change.
    if (!next.loading && (next.entries !== previous.entries || previous.loading)) {
      const message = announcement(announcedFrom ?? [], next.entries);
      announcedFrom = next.entries;
      if (message) deps.announce(message);
    }
    for (const listener of listeners) listener();
  }

  /** The visitor's own tickets. Also run by the live sync. */
  async function load() {
    if (!deps.signedIn) {
      set({ loading: false });
      return;
    }
    const request = ticketRequests.start();
    try {
      const res = await deps.api.queue.my();
      if (!ticketRequests.isCurrent(request)) return;
      if (!res.ok) {
        set({ error: { from: "load", message: "Couldn't load your queue. Try again in a moment." } });
        return;
      }
      for (const e of res.data.entries) {
        if (!firstSeenAhead.has(e.id)) firstSeenAhead.set(e.id, e.positionAhead);
      }
      // A load error is cleared only here, so a load that keeps failing in the background does not
      // blink the message away and announce it again on every re-read.
      set({ entries: res.data.entries, error: state.error?.from === "load" ? null : state.error });
    } catch {
      if (ticketRequests.isCurrent(request)) {
        set({ error: { from: "load", message: "No connection. Check your internet and try again." } });
      }
    } finally {
      set({ loading: false });
    }
  }

  /**
   * After a join or a leave: the visitor's tickets, and the clinics on screen re-read in place, so
   * one that closed drops out without losing the search or the rows loaded.
   */
  async function refresh() {
    await Promise.all([load(), deps.clinics.now()]);
  }

  /** A failed leave shows in its confirmation if that is still on screen, otherwise at the top. */
  function reportLeaveFailure(entryId: string, message: string) {
    if (leaveConfirmShown(state, entryId)) set({ leaveError: { entryId, message } });
    else set({ error: { from: "action", message } });
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState(): VisitorState {
      return state;
    },
    /** The session, API client and announcer the screen has now. */
    setDeps(next: Partial<VisitorDeps>) {
      deps = { ...deps, ...next };
    },
    /**
     * The screen went (a tab switch, say): a load still in flight is no longer read out, as the
     * announcement effect it replaces never ran after unmount. A remount restores it through setDeps.
     */
    dispose() {
      deps = { ...deps, announce: () => undefined };
    },
    load,

    /**
     * What the live sync re-reads: always the visitor's tickets. The public clinic list is re-read
     * as well only for a queue update at a clinic where they hold an active ticket, as before QM-90.
     * Catch-ups, periodic checks and updates from clinics listened to only because a visit ended
     * there (QM-91) leave the list alone, so they add no requests to it. A burst of updates re-reads
     * it at most once every 15 s per page shown (QM-102).
     */
    async syncRefresh(sync: LiveRefresh) {
      if (!eventTouchesClinicList(sync, state.entries)) return load();
      await Promise.all([load(), deps.clinics.afterQueueUpdate()]);
    },

    /** Try again after a failed load: a failed join or leave is not cleared by a load, so this clears it. */
    retry() {
      set({ error: null });
      return load();
    },

    setAlertsOn(alertsOn: boolean) {
      set({ alertsOn });
    },

    /**
     * QM-75: turns SMS alerts on or off for one of the visitor's tickets. One change at a time; a
     * refused or lost one leaves the ticket as stored and says why beside its switch.
     */
    async setTicketAlerts(entryId: string, smsConsent: boolean) {
      // One change at a time. A second tap on the same ticket's switch is ignored too: the switch
      // already shows the value asked for while the change is on its way.
      if (!deps.signedIn || state.ticketAlerts) return;
      set({ ticketAlerts: { entryId, smsConsent }, ticketAlertsError: null });
      try {
        const res = await deps.api.queue.setAlerts(entryId, { smsConsent });
        if (!res.ok) {
          const toProfile = res.code === TicketAlertsErrorCodeSchema.enum.PHONE_NOT_VERIFIED;
          set({
            ticketAlertsError: {
              entryId,
              message: refusalMessage(res, "Couldn't change alerts for this ticket."),
              ...(toProfile ? { toProfile: true as const } : {}),
            },
            // SMS stopped being configured since /auth/me was read: no switch offers to turn it on (QM-212).
            ...(res.code === TicketAlertsErrorCodeSchema.enum.SMS_NOT_CONFIGURED ? { smsAlerts: false } : {}),
          });
          // The ticket may have ended (ENTRY_NOT_ACTIVE) or changed: show what is stored now.
          void load();
          return;
        }
        const stored = res.data.entry.smsConsent;
        set({ entries: state.entries.map((e) => (e.id === entryId ? { ...e, smsConsent: stored } : e)) });
        // A load started before the change would show the old consent when it lands; this newer one
        // supersedes it (the latest-request guard drops the older answer).
        void load();
      } catch {
        set({ ticketAlertsError: { entryId, message: "No connection. Check your internet and try again." } });
        // The change may have been stored before the answer was lost: re-read rather than guess.
        void load();
      } finally {
        set({ ticketAlerts: null });
      }
    },

    /**
     * QM-212: reads whether SMS alerts can be turned on; the screen shows the switch only then.
     * QM-222: and the channel they go out on, which the screen's alert copy names.
     */
    async loadAlerts() {
      if (!deps.signedIn) return;
      const profile = await loadProfile(deps.api);
      set({ smsAlerts: smsAlertsAvailable(profile), alertChannel: alertChannel(profile) });
    },

    async join(locationId: string) {
      if (!deps.signedIn) return;
      set({ error: null, joinError: null, joiningId: locationId });
      try {
        const res = await deps.api.queue.join(
          buildJoinRequest(locationId, state.alertsOn && state.smsAlerts, createIdempotencyKey(locationId)),
        );
        if (!res.ok) {
          const failure = joinFailure(res, "Couldn't join the queue. You may already have an active token.");
          if (failure.atClinic) set({ joinError: { locationId, message: failure.message } });
          else set({ error: { from: "action", message: failure.message, ...(failure.toProfile ? { toProfile: true } : {}) } });
          return;
        }
        await refresh();
      } catch {
        set({ error: { from: "action", message: "No connection. Check your internet and try joining again." } });
      } finally {
        set({ joiningId: null });
      }
    },

    /** Opens the leave confirmation for a ticket. */
    askLeave(entryId: string) {
      set({ leaveError: null, confirmLeaveId: entryId });
    },

    /** "Stay in the queue": closes the confirmation. */
    stay() {
      set({ confirmLeaveId: null, leaveError: null });
    },

    async leave(entryId: string) {
      if (!deps.signedIn) return;
      set({ leaveError: null, cancellingId: entryId });
      try {
        const res = await deps.api.queue.cancel(entryId);
        if (!res.ok) {
          reportLeaveFailure(entryId, refusalMessage(res, "Couldn't leave the queue."));
          return;
        }
        await refresh();
      } catch {
        reportLeaveFailure(entryId, "No connection. Check your internet and try again.");
      } finally {
        set({ cancellingId: null });
      }
    },
  };
}

export type VisitorController = ReturnType<typeof createVisitorController>;
