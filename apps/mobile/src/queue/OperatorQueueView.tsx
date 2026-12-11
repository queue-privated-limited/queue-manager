import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { type Gender, type QueueEntryDto, type ServiceLocationDto } from "@qm/shared";
import { useAuth } from "../auth/AuthContext";
import { loadClinicProfile } from "../clinic/clinicProfile";
import { walkInAlertsNote, type ReviewStatus } from "../clinic/reviewBanner";
import { readApiError, readApiErrorMessage } from "../ui/apiError";
import { Button, Numeral, StatusPill, TextField, useRevealInScreen } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { statusPill } from "../ui/statusPill";
import { tokenRowLabel, WALK_IN_ALERTS_SWITCH_TEXT, walkInAlertsLabel } from "./ticketLabels";
import {
  accessLostBannerVisible,
  accessLostMessage,
  accessLostOutcome,
  deskRefusalMessage,
  nextSelectedLocationId,
  type AccessLostBanner,
} from "./accessLost";
import { useQueueLiveSync } from "./useQueueLiveSync";
import { LiveSyncBanner } from "./LiveSyncBanner";
import { QueueDayControls } from "./QueueDayControls";
import { createLatestRequestGuard } from "./latestRequest";
import { createDeskSelection } from "./deskSelection";
import { liveQueueState } from "./liveQueueState";
import { boardEntry } from "./boardEntry";
import { boardNameProps, boardNameStyle } from "./boardName";
import {
  bringBackPlacement,
  revealUndoNow,
  undoAnchor,
  undoFor,
  undoSlot,
  UNDO_SECONDS,
  type UndoAnchor,
} from "./deskUndo";
import { buildWalkInRequest, createWalkInKey, walkInConfirmation } from "./walkIn";
import { useAnnouncer } from "../ui/useAnnouncer";
import type { LiveRefresh } from "./liveSync";
import { chimeQuiet, createArrivalWatch, type ArrivalReadCause } from "./arrivals";
import { browserChime, browserStorage, readFlag, SHORTCUTS_OFF_KEY, writeFlag } from "./chime";
import { isTypingTarget, type DeskShortcut } from "./deskShortcuts";
import { useChimeUnlock, useDeskShortcuts } from "./useDeskShortcuts";
import { ShortcutHelp } from "./ShortcutHelp";

type MissedEntry = { id: string; tokenNumber: number; patientName: string; entryType: string; missedAt: string };
type DeskTarget = "WAITING" | "IN_PROGRESS" | "COMPLETED" | "NO_SHOW" | "CANCELLED";

const GENDERS: Gender[] = ["MALE", "FEMALE", "OTHER"];

/** Staff desk (QM-54): Now serving board, live queue rows, walk-in intake (two columns ≥900px). */
export function OperatorQueueView({ onSetUpClinic }: { onSetUpClinic?: () => void }) {
  const { user, authFetch } = useAuth();
  const signedIn = Boolean(user);
  const wide = useWindowDimensions().width >= 900;
  const [locations, setLocations] = useState<ServiceLocationDto[]>([]);
  // QM-138: the clinic's review status from /auth/me, so the queue's status line and Reopen say
  // whether visitors can join, as the Clinic tab does. Until it is read, the approved wording.
  const [reviewStatus, setReviewStatus] = useState<ReviewStatus>(undefined);
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(null);
  const [entries, setEntries] = useState<QueueEntryDto[]>([]);
  // Live-queue load state, separate from form errors, so "empty" is shown only after a load (QM-32).
  const [queueLoaded, setQueueLoaded] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  // Only the newest live-queue request may update state (polls, refreshes and location
  // switches overlap); older responses are dropped.
  const queueRequests = useRef(createLatestRequestGuard()).current;
  // QM-153: a desk action's result, or the access check's line, shows only at the location it was
  // started at. The operator's picks reach it at once (pickLocation); other moves follow the state.
  const [selection] = useState(createDeskSelection);
  useEffect(() => selection.follow(selectedLocationId), [selectedLocationId, selection]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [callingNext, setCallingNext] = useState(false);
  const [updatingEntryId, setUpdatingEntryId] = useState<string | null>(null);
  const [notesByEntryId, setNotesByEntryId] = useState<Record<string, string>>({});
  // QM-64: undo after quick desk actions, confirm before removing, bring back today's no-shows.
  const [missed, setMissed] = useState<MissedEntry[]>([]);
  type UndoOffer = {
    entryId: string;
    tokenNumber: number;
    status: QueueEntryDto["status"];
    target: DeskTarget;
    message: string;
    /** QM-95: where in the list the action was taken; the bar is drawn there (see undoSlot). */
    anchor: UndoAnchor;
  };
  const [undo, setUndo] = useState<UndoOffer | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undoBarRef = useRef<ComponentRef<typeof View>>(null);
  const reveal = useRevealInScreen();
  /**
   * QM-95: the offer the bar has been scrolled into view for after its own action settled. Until
   * then (the action's refresh may still move the bar) every layout reveals it; after that, live
   * refreshes that only move the bar do not pull the screen back (see revealUndoNow).
   */
  const revealedUndo = useRef<UndoOffer | null>(null);
  const undoSettling = undo !== null && updatingEntryId === undo.entryId;
  const revealUndoBar = () => {
    if (!undo || !revealUndoNow(undoSettling, revealedUndo.current === undo)) return;
    if (!undoSettling) revealedUndo.current = undo;
    reveal(undoBarRef.current);
  };
  // Once the action's refresh is in, the bar is where it will stay: show it there once more.
  useEffect(() => {
    revealUndoBar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [undo, undoSettling]);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);
  const { announce, region: announcer } = useAnnouncer("polite");
  // QM-73: keyboard shortcuts and a chime when a visitor joins, both web only.
  const isWeb = Platform.OS === "web";
  const [chime] = useState(() => (isWeb ? browserChime() : null));
  useChimeUnlock(chime);
  const [chimeOn, setChimeOn] = useState(() => !(chime?.muted ?? true));
  const [shortcutsOn, setShortcutsOn] = useState(() => !readFlag(browserStorage(), SHORTCUTS_OFF_KEY));
  const [helpOpen, setHelpOpen] = useState(false);
  const helpButton = useRef<ComponentRef<typeof Pressable>>(null);
  const nameField = useRef<ComponentRef<typeof TextInput>>(null);
  // What this desk has seen at the location and its own walk-ins, so only visitors who just
  // joined chime.
  const arrivalWatch = useRef(createArrivalWatch()).current;
  // The desk's own requests in flight: a key press does nothing meanwhile, so a quick double
  // press never calls twice (a ref, since state only changes on the next render).
  const deskRequests = useRef({ inFlight: 0 }).current;
  // The desk's own walk-ins in flight and when the last one settled. The stream's event for a
  // walk-in can arrive before its response names the entry, so the chime stays quiet meanwhile.
  const walkInRequests = useRef({ inFlight: 0, lastSettledAt: null as number | null }).current;
  const beginDeskRequest = useCallback(
    (walkIn = false) => {
      deskRequests.inFlight += 1;
      if (walkIn) walkInRequests.inFlight += 1;
      return () => {
        deskRequests.inFlight -= 1;
        if (!walkIn) return;
        walkInRequests.inFlight -= 1;
        walkInRequests.lastSettledAt = Date.now();
      };
    },
    [deskRequests, walkInRequests],
  );
  const [error, setError] = useState<string | null>(null);
  const [accessLost, setAccessLost] = useState<{ banner: AccessLostBanner; message: string } | null>(null);

  const [patientName, setPatientName] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [ageText, setAgeText] = useState("");
  const [gender, setGender] = useState<Gender | null>(null);
  const [smsConsent, setSmsConsent] = useState(false);
  // QM-65: one idempotency key per submission (reused by its retries), a shared-phone check, and
  // the issued token shown prominently after intake.
  const walkInKey = useRef<string | null>(null);
  const [duplicatePhone, setDuplicatePhone] = useState<{ tokenNumber: number } | null>(null);
  // Intake errors show next to the form, which sits below the whole queue on a phone.
  const [intakeError, setIntakeError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ tokenNumber: number; patientName: string; positionAhead: number } | null>(null);
  useEffect(() => {
    // An edited form is a new submission; so is another location.
    walkInKey.current = null;
    setDuplicatePhone(null);
    setIntakeError(null);
  }, [patientName, phoneNumber, ageText, gender, smsConsent, selectedLocationId]);
  useEffect(() => setIssued(null), [selectedLocationId]);
  // QM-156: a token issued after the operator switched location, confirmed on the new one by a note
  // naming where it was issued. It shows only at the location selected when it was issued, and
  // lasts until dismissed, the next submission or the operator's next pick.
  const [issuedElsewhere, setIssuedElsewhere] = useState<{ text: string; shownAt: string } | null>(null);
  const issuedElsewhereText =
    issuedElsewhere && issuedElsewhere.shownAt === selectedLocationId ? issuedElsewhere.text : null;

  // QM-138: read on every location load and on pull-to-refresh, so an approval or suspension
  // shows without reopening the desk.
  const loadReviewStatus = useCallback(async () => {
    const profile = await loadClinicProfile(authFetch);
    if (profile) setReviewStatus(profile.organizationReviewStatus);
  }, [authFetch]);

  /** Resolves to the reloaded list, or null when it could not be loaded. */
  const loadLocations = useCallback(async (): Promise<ServiceLocationDto[] | null> => {
    if (!signedIn) {
      setLoading(false);
      return null;
    }
    setError(null);
    void loadReviewStatus();
    try {
      const locRes = await authFetch(`/queue/locations`);
      if (!locRes.ok) {
        setError(await readApiErrorMessage(locRes, "Unable to load assigned locations."));
        return null;
      }
      const locData = (await locRes.json()) as { locations: ServiceLocationDto[] };
      const list = locData.locations ?? [];
      setLocations(list);
      setSelectedLocationId((prev) => nextSelectedLocationId(prev, list.map((l) => l.id)));
      return list;
    } catch {
      setError("Network error while loading assigned locations.");
      return null;
    } finally {
      setLoading(false);
    }
  }, [signedIn, loadReviewStatus]);

  const loadLiveQueue = useCallback(
    /** `cause` tells the new-arrival chime why the queue is re-read (QM-73); see ArrivalReadCause. */
    async (locationId: string, cause: ArrivalReadCause = "desk") => {
      if (!signedIn) return;
      const request = queueRequests.start();
      arrivalWatch.readStarted(cause);
      // queueError is cleared only on success, so a persistent failure doesn't flash a
      // spinner or re-announce the alert on every poll.
      try {
        const liveRes = await authFetch(
          `/queue/live?locationId=${encodeURIComponent(locationId)}`,
        );
        if (!liveRes.ok) {
          const message = await readApiErrorMessage(liveRes, "Unable to load live queue.");
          if (queueRequests.isCurrent(request)) setQueueError(message);
          return;
        }
        const liveData = (await liveRes.json()) as {
          entries: QueueEntryDto[];
          missed?: MissedEntry[];
          location?: ServiceLocationDto;
          serverTime?: string;
        };
        if (!queueRequests.isCurrent(request)) return;
        const nextEntries = liveData.entries ?? [];
        const nextMissed = liveData.missed ?? [];
        // QM-73: chime for visitors who joined since the last read. A first load or another
        // location only records what is there.
        const arrivals = arrivalWatch.readLanded(locationId, nextEntries, nextMissed, liveData.serverTime);
        if (arrivals.length > 0 && !chimeQuiet(Date.now(), walkInRequests)) {
          chime?.play();
          const tokens = arrivals.map((e) => e.tokenNumber).sort((a, b) => a - b);
          announce(tokens.length === 1 ? `New visitor: token ${tokens[0]}.` : `New visitors: tokens ${tokens.join(", ")}.`);
        }
        setEntries(nextEntries);
        setMissed(nextMissed);
        // QM-67: another desk or the Clinic tab may have closed or reopened the day.
        const fresh = liveData.location;
        if (fresh) setLocations((list) => list.map((l) => (l.id === fresh.id ? fresh : l)));
        setQueueLoaded(true);
        setQueueError(null);
      } catch {
        if (queueRequests.isCurrent(request)) setQueueError("Network error while loading live queue.");
      }
    },
    [signedIn, queueRequests, arrivalWatch, walkInRequests, chime, announce],
  );

  useEffect(() => {
    void loadLocations();
  }, [loadLocations]);

  // QM-73: on a location switch only, what the desk saw is forgotten: a load at another location
  // may be dropped or fail, so coming back here starts afresh too. Declared before the load below
  // so it runs first.
  useEffect(() => {
    arrivalWatch.reset();
  }, [selectedLocationId, arrivalWatch]);

  useEffect(() => {
    // A different location starts unloaded, so its first render is "loading", not "empty",
    // and any response still in flight for the previous location is dropped.
    queueRequests.invalidate();
    setQueueLoaded(false);
    setQueueError(null);
    setEntries([]);
    if (selectedLocationId) {
      void loadLiveQueue(selectedLocationId);
    }
  }, [selectedLocationId, loadLiveQueue, queueRequests]);

  const refreshSelectedQueue = useCallback(
    (refresh?: LiveRefresh) => {
      if (selectedLocationId) {
        // From live sync: an event that absorbed a catch-up re-read is read as a catch-up, with
        // no chime. Called with nothing (Close day, Reopen), it is the desk's own reload.
        const cause: ArrivalReadCause = !refresh
          ? "desk"
          : refresh.cause === "event" && !refresh.catchUp
            ? "event"
            : "catchUp";
        return loadLiveQueue(selectedLocationId, cause);
      }
    },
    [selectedLocationId, loadLiveQueue],
  );

  // QM-67: the server refused this location while the desk was open. Reload what the operator may
  // still run. Only if that confirms the location is gone does sync stop: another location takes
  // over, or the empty state shows, with a line saying why.
  const handleAccessLost = useCallback(async () => {
    const lostId = selectedLocationId;
    if (!lostId) return "retry";
    const check = selection.start(lostId);
    const lostName = locations.find((l) => l.id === lostId)?.name;
    const reloaded = await loadLocations();
    const assignedIds = reloaded?.map((l) => l.id) ?? null;
    const outcome = accessLostOutcome(lostId, assignedIds);
    // If the operator picked another location meanwhile, the line would land on that one.
    if (outcome === "stop" && selection.notPickedSince(check)) {
      setAccessLost({
        banner: { lostId, shownFor: nextSelectedLocationId(lostId, assignedIds ?? []) },
        message: accessLostMessage(lostName),
      });
    }
    return outcome;
  }, [locations, selectedLocationId, loadLocations, selection]);

  // The line goes once the operator picks another location or the lost one is theirs again.
  const accessLostNote =
    accessLost && accessLostBannerVisible(accessLost.banner, selectedLocationId, locations.map((l) => l.id))
      ? accessLost.message
      : null;
  useEffect(() => {
    if (accessLost && !accessLostNote) setAccessLost(null);
  }, [accessLost, accessLostNote]);

  const liveLocationIds = useMemo(() => (selectedLocationId ? [selectedLocationId] : []), [selectedLocationId]);
  const liveStatus = useQueueLiveSync({
    enabled: Boolean(signedIn && selectedLocationId),
    authFetch,
    locationIds: liveLocationIds,
    onRefresh: refreshSelectedQueue,
    onAccessLost: handleAccessLost,
  });

  /** The operator picks a location: what is still in flight, and the error shown, were for the last one. */
  function pickLocation(id: string) {
    if (id !== selectedLocationId) setError(null);
    // Cleared before the pick, so a walk-in answered between this pick and its render keeps its note
    // (QM-156).
    setIssuedElsewhere(null);
    selection.pick(id);
    setSelectedLocationId(id);
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      if (selectedLocationId) {
        void loadReviewStatus();
        await loadLiveQueue(selectedLocationId);
      } else {
        await loadLocations();
      }
    } finally {
      setRefreshing(false);
    }
  }

  async function handleWalkInSubmit(allowDuplicatePhone = false) {
    if (!signedIn || !selectedLocationId) return;
    // The card is for the last patient; a new submission must not leave it looking current.
    setIssued(null);
    setIssuedElsewhere(null);
    walkInKey.current ??= createWalkInKey();
    const request = buildWalkInRequest(
      selectedLocationId,
      { patientName, phoneNumber, ageText, gender, smsConsent },
      walkInKey.current,
      allowDuplicatePhone,
    );
    if (!request.ok) {
      setIntakeError(request.error);
      return;
    }

    const at = selection.start(selectedLocationId);
    setIntakeError(null);
    setDuplicatePhone(null);
    setSubmitting(true);
    const endDeskRequest = beginDeskRequest(true);
    try {
      const res = await authFetch(`/queue/walk-in`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(request.body),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: { code?: string; message?: string; details?: { tokenNumber?: number } };
        } | null;
        if (body?.error?.code === "DUPLICATE_PHONE" && typeof body.error.details?.tokenNumber === "number") {
          if (selection.isCurrent(at)) setDuplicatePhone({ tokenNumber: body.error.details.tokenNumber });
          return;
        }
        const message = await deskRefusalMessage(
          res.status,
          {
            code: typeof body?.error?.code === "string" ? body.error.code : null,
            message: body?.error?.message ?? "Could not add walk-in patient.",
          },
          selection.checkWhileCurrent(at, handleAccessLost),
        );
        if (selection.isCurrent(at)) setIntakeError(message);
        return;
      }
      const { entry } = (await res.json()) as { entry: QueueEntryDto };
      // The patient has a token either way, so the form is cleared and the token announced. The
      // card and the queue reload belong to the location it was issued at (QM-153); after a switch,
      // the new location shows a note naming that location instead (QM-156).
      const current = selection.isCurrent(at);
      setPatientName("");
      setPhoneNumber("");
      setAgeText("");
      setGender(null);
      setSmsConsent(false);
      const confirmation = walkInConfirmation(
        { tokenNumber: entry.tokenNumber, patientName: request.body.patientName },
        at.locationId,
        current,
        locations,
      );
      announce(confirmation.announcement);
      if (confirmation.note !== null) {
        const shownAt = selection.selectedId();
        if (shownAt) setIssuedElsewhere({ text: confirmation.note, shownAt });
        return;
      }
      arrivalWatch.addOwn(entry.id);
      setIssued({ tokenNumber: entry.tokenNumber, patientName: entry.patientName ?? request.body.patientName, positionAhead: entry.positionAhead });
      await loadLiveQueue(selectedLocationId);
    } catch {
      // The key is kept, so pressing Issue token again returns this same token if it was created.
      // At another location the key is a new one, so that advice would be wrong there.
      if (selection.isCurrent(at)) {
        setIntakeError("Network error while adding walk-in. Press Issue token again without changing the form: if the token was created, you'll get the same one.");
      }
    } finally {
      endDeskRequest();
      setSubmitting(false);
    }
  }

  async function handleCallNext() {
    if (!signedIn || !selectedLocationId) return;
    const at = selection.start(selectedLocationId);
    setError(null);
    setCallingNext(true);
    const endDeskRequest = beginDeskRequest();
    try {
      const res = await authFetch(`/queue/call-next`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ locationId: selectedLocationId }),
      });
      if (!res.ok) {
        const message = await deskRefusalMessage(res.status, await readApiError(res, "Could not call next token."), selection.checkWhileCurrent(at, handleAccessLost));
        if (selection.isCurrent(at)) setError(message);
        return;
      }
      if (selection.isCurrent(at)) await loadLiveQueue(selectedLocationId);
    } catch {
      if (selection.isCurrent(at)) setError("Network error while calling next token.");
    } finally {
      endDeskRequest();
      setCallingNext(false);
    }
  }

  function showUndo(next: UndoOffer | null) {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = null;
    setUndo(next);
    if (next) {
      undoTimer.current = setTimeout(() => setUndo(null), UNDO_SECONDS * 1000);
      announce(`${next.message} Undo available for ${UNDO_SECONDS} seconds.`);
    }
  }

  /** Drops the Undo offer only if it's for this entry: acting on another token keeps it. */
  function dropUndoFor(entryId: string) {
    setUndo((current) => {
      if (current?.entryId !== entryId) return current;
      if (undoTimer.current) clearTimeout(undoTimer.current);
      undoTimer.current = null;
      return null;
    });
  }

  // Undo and a pending removal belong to the location they were offered at.
  useEffect(() => {
    showUndo(null);
    setConfirmRemoveId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLocationId]);

  async function handleStatusUpdate(
    entry: { id: string; tokenNumber: number; status: QueueEntryDto["status"] },
    status: DeskTarget,
    options: { reason?: string; isUndo?: boolean; placement?: "original" | "end" } = {},
  ) {
    if (!signedIn || !selectedLocationId) return;
    const entryId = entry.id;
    const anchor = undoAnchor(entries.map((e) => e.id), entryId);
    const at = selection.start(selectedLocationId);
    setError(null);
    setUpdatingEntryId(entryId);
    const endDeskRequest = beginDeskRequest();
    try {
      const note = notesByEntryId[entryId]?.trim();
      const res = await authFetch(`/queue/${entryId}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          status,
          ...(status === "COMPLETED" && note ? { notes: note } : {}),
          ...(options.reason ? { reason: options.reason } : {}),
          ...(options.placement ? { placement: options.placement } : {}),
          // The status this desk saw: if another desk moved the entry since, nothing changes.
          expectedStatus: entry.status,
        }),
      });
      if (!res.ok) {
        const err = await readApiError(res, "Could not update token status.");
        const message =
          err.code === "STATUS_CHANGED"
            ? `Token ${entry.tokenNumber} changed at another desk${options.isUndo ? "; nothing was undone" : ""}. The queue has been refreshed.`
            : await deskRefusalMessage(res.status, err, selection.checkWhileCurrent(at, handleAccessLost));
        if (!selection.isCurrent(at)) return;
        setError(message);
        if (err.code === "STATUS_CHANGED" || err.code === "BRING_BACK_WINDOW_PASSED") {
          await loadLiveQueue(selectedLocationId);
        }
        return;
      }
      setNotesByEntryId((prev) => {
        const next = { ...prev };
        delete next[entryId];
        return next;
      });
      // The Undo offer and the queue belong to the location the change was made at.
      if (!selection.isCurrent(at)) return;
      setConfirmRemoveId(null);
      const offer = options.isUndo ? null : undoFor(entry.status, status, entry.tokenNumber);
      // The entry is now in `status`; Undo moves it from there to offer.target.
      if (offer) {
        showUndo({ entryId, tokenNumber: entry.tokenNumber, status: status as QueueEntryDto["status"], ...offer, anchor });
      }
      else dropUndoFor(entryId);
      await loadLiveQueue(selectedLocationId);
    } catch {
      if (selection.isCurrent(at)) setError("Network error while updating token status.");
    } finally {
      endDeskRequest();
      setUpdatingEntryId(null);
      // An undo's bar stays up (with its spinner) until the request settles, then goes.
      if (options.isUndo) dropUndoFor(entryId);
    }
  }

  function runUndo(offer: UndoOffer) {
    // Keep the bar up while the undo is in flight; stop it timing out underneath.
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = null;
    void handleStatusUpdate({ id: offer.entryId, tokenNumber: offer.tokenNumber, status: offer.status }, offer.target, {
      isUndo: true,
    });
  }

  /** Focus goes back to the button that opened the list, unless the operator is typing in a field. */
  function closeHelp(returnFocus = true) {
    setHelpOpen(false);
    if (returnFocus) helpButton.current?.focus();
  }

  function setChime(on: boolean) {
    chime?.setMuted(!on);
    setChimeOn(on);
    announce(on ? "New-arrival chime on." : "New-arrival chime off.");
  }

  function setShortcuts(on: boolean) {
    writeFlag(browserStorage(), SHORTCUTS_OFF_KEY, !on);
    setShortcutsOn(on);
  }

  /**
   * QM-73: a key does what its button does, and nothing where the button is missing or busy.
   * Returns false only for an Esc with nothing to close, so the browser still gets it.
   */
  function handleShortcut(shortcut: DeskShortcut, target: unknown): boolean {
    const busy = deskRequests.inFlight > 0 || updatingEntryId !== null;
    const loaded = queueLoaded && Boolean(selectedLocationId);
    switch (shortcut) {
      case "escape":
        if (helpOpen) closeHelp(!isTypingTarget(target));
        else if (confirmRemoveId) setConfirmRemoveId(null);
        else return false;
        return true;
      case "toggleHelp":
        if (helpOpen) closeHelp();
        else setHelpOpen(true);
        return true;
      case "toggleChime":
        if (chime) setChime(!chimeOn);
        return true;
      case "walkIn":
        nameField.current?.focus();
        return true;
      case "refresh":
        if (!refreshing) {
          announce("Refreshing the queue.");
          void handleRefresh();
        }
        return true;
      case "callNext":
        if (loaded && !callingNext && !busy) {
          announce("Calling the next token.");
          void handleCallNext();
        }
        return true;
    }
    if (!loaded || busy) return true;
    // The rest act on a token; the result is announced with its Undo offer.
    const byToken = (a: QueueEntryDto, b: QueueEntryDto) => a.tokenNumber - b.tokenNumber;
    const { entry: onBoard, serving } = boardEntry(entries);
    switch (shortcut) {
      case "start": {
        const next = entries.filter((e) => e.status === "WAITING" || e.status === "NOTIFIED").sort(byToken)[0];
        if (next) void handleStatusUpdate(next, "IN_PROGRESS");
        else announce("No one is waiting.");
        return true;
      }
      case "complete":
        if (onBoard && serving) void handleStatusUpdate(onBoard, "COMPLETED");
        else announce("No token is being served.");
        return true;
      case "noShow":
        if (onBoard) void handleStatusUpdate(onBoard, "NO_SHOW");
        else announce("No token on the board.");
        return true;
      case "undo":
        if (undo) runUndo(undo);
        else announce("Nothing to undo.");
        return true;
    }
    return true;
  }
  useDeskShortcuts(isWeb && shortcutsOn && !loading && locations.length > 0, handleShortcut);

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.ink} />
        <Text style={styles.muted}>Loading the desk...</Text>
      </View>
    );
  }

  const queueState = liveQueueState({ loaded: queueLoaded, error: queueError, count: entries.length });

  // QM-67: a provider with no location yet sets one up in the Clinic tab; there is no one to ask.
  if (locations.length === 0 && !error && user?.role === "SERVICE_PROVIDER") {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>You have no locations yet. Add your first one to start a queue.</Text>
        {onSetUpClinic ? <Button label="Set up your clinic" onPress={onSetUpClinic} /> : null}
      </View>
    );
  }

  if (locations.length === 0) {
    return (
      <View style={styles.center}>
        <Text style={error ? styles.error : styles.muted} accessibilityRole={error || accessLostNote ? "alert" : undefined}>
          {error ?? accessLostNote ?? "No service locations are assigned to your account yet. Ask your provider to add you."}
        </Text>
        <Button label="Try again" variant="secondary" onPress={() => void loadLocations()} />
      </View>
    );
  }

  const { entry: shown, serving } = boardEntry(entries);
  const waitingCount = entries.filter((e) => e.status === "WAITING" || e.status === "NOTIFIED").length;
  const selectedLocation = locations.find((l) => l.id === selectedLocationId);

  const board = (
    <View style={styles.board} accessibilityRole="summary">
      <View style={styles.boardMain}>
        <Text style={styles.boardLabel}>{serving ? "Now serving" : "Up next"}</Text>
        {shown ? (
          <>
            <Numeral size={type.display.m} color={colors.onInk}>
              {shown.tokenNumber}
            </Numeral>
            <Text style={styles.boardName} {...boardNameProps}>
              {shown.patientName}
            </Text>
          </>
        ) : (
          <Text style={styles.boardName}>{queueState === "error" ? "Queue unavailable" : queueState === "loading" ? "Loading..." : "No one waiting"}</Text>
        )}
      </View>
      {/* Right-aligned beside the token on wide screens; left-aligned when the board stacks. */}
      <View style={[styles.boardSide, { alignItems: wide ? "flex-end" : "flex-start" }]}>
        <Text style={styles.boardLabel} accessibilityLiveRegion="polite">
          {queueLoaded ? `${waitingCount} waiting` : " "}
        </Text>
        <Button
          label="Call next"
          loadingLabel="Calling..."
          variant="secondary"
          loading={callingNext}
          onPress={() => void handleCallNext()}
        />
      </View>
    </View>
  );

  // QM-95: Undo shows where the action was taken (in the row's place in the list), not above a
  // list that may be scrolled out of view, and scrolls into view if it still isn't visible.
  const undoAt = undo ? undoSlot(entries.map((e) => e.id), undo.entryId, undo.anchor) : -1;
  const undoBar = undo ? (
    <View
      key="undo"
      ref={undoBarRef}
      onLayout={revealUndoBar}
      style={[styles.undoBar, queueState === "list" && styles.undoBarInList]}
    >
      <Text style={styles.undoText}>{undo.message}</Text>
      <Button
        label="Undo"
        accessibilityLabel={`Undo: ${undo.message}`}
        variant="secondary"
        loading={updatingEntryId === undo.entryId}
        onPress={() => runUndo(undo)}
      />
    </View>
  ) : null;

  const queue = (
    <View style={[styles.column, wide && styles.columnWide]}>
      <View style={styles.queueHeader}>
        <Text
          style={styles.sectionTitle}
          accessibilityRole="header"
          accessibilityLabel={queueLoaded ? `Live queue, ${entries.length} active` : "Live queue, loading"}
        >
          Live queue
        </Text>
        <View style={styles.headerActions}>
          {isWeb ? (
            <Pressable
              ref={helpButton}
              onPress={() => (helpOpen ? closeHelp() : setHelpOpen(true))}
              accessibilityRole="button"
              aria-expanded={helpOpen}
              style={({ pressed }) => [styles.textButton, pressed && styles.textButtonPressed]}
            >
              <Text style={styles.textButtonLabel}>Keyboard shortcuts (?)</Text>
            </Pressable>
          ) : null}
          <Button
            label="Refresh"
            loadingLabel="Refreshing..."
            variant="secondary"
            loading={refreshing}
            onPress={() => void handleRefresh()}
          />
        </View>
      </View>

      {helpOpen ? (
        <ShortcutHelp
          shortcutsOn={shortcutsOn}
          onShortcutsOnChange={setShortcuts}
          chimeOn={chimeOn}
          onChimeOnChange={setChime}
          onClose={() => closeHelp()}
        />
      ) : null}

      {queueError && queueLoaded ? (
        <Text style={styles.error} accessibilityRole="alert">
          {queueError} Showing the last loaded queue.
        </Text>
      ) : null}

      {/* With no list to sit in (the last row just left, or it is loading), the bar heads the section. */}
      {queueState !== "list" ? undoBar : null}

      {queueState === "loading" ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.ink} />
          <Text style={styles.muted}>Loading the live queue...</Text>
        </View>
      ) : queueState === "error" ? (
        <View style={styles.center}>
          <Text style={styles.error} accessibilityRole="alert">
            {queueError}
          </Text>
          <Button label="Try again" variant="secondary" onPress={() => void handleRefresh()} />
        </View>
      ) : queueState === "empty" ? (
        <Text style={styles.muted}>No one is in the queue. Add a walk-in to start.</Text>
      ) : (
        <View style={styles.list}>
          {entries.flatMap((entry, i) => {
            const isUpdating = updatingEntryId === entry.id;
            const details = [
              entry.entryType === "WALK_IN" ? "Walk-in" : "Online",
              entry.gender ? GENDER_LABELS[entry.gender] : null,
              entry.age !== null && entry.age !== undefined ? `${entry.age} yrs` : null,
            ]
              .filter(Boolean)
              .join(", ");
            return [
              // QM-95: the Undo bar sits as a keyed sibling just above the row at its slot.
              ...(undoAt === i ? [undoBar] : []),
              <View key={entry.id} style={[styles.row, i > 0 && styles.rowDivider]}>
                {/* One screen-reader item, not the bare token number then each Text (QM-141). */}
                <View
                  style={styles.rowTop}
                  accessible
                  accessibilityLabel={tokenRowLabel(entry.tokenNumber, [
                    entry.patientName,
                    details,
                    statusPill(entry.status).label,
                  ])}
                >
                  <Numeral size={36} style={styles.rowToken}>
                    {entry.tokenNumber}
                  </Numeral>
                  {/* The pill sits under the name, not beside it: beside it, a long name on a phone was squeezed
                      into a narrow column and broke mid-word (QM-99). */}
                  <View style={styles.rowText}>
                    <Text style={styles.rowName}>{entry.patientName}</Text>
                    <View style={styles.rowMetaLine}>
                      <Text style={styles.rowMeta}>{details}</Text>
                      <StatusPill status={entry.status} />
                    </View>
                  </View>
                </View>
                {entry.status === "IN_PROGRESS" ? (
                  <TextField
                    label="Visit notes (optional, non-clinical)"
                    maxLength={1000}
                    value={notesByEntryId[entry.id] ?? ""}
                    onChangeText={(text) => setNotesByEntryId((prev) => ({ ...prev, [entry.id]: text }))}
                    accessibilityLabel={`Visit notes for token ${entry.tokenNumber}`}
                  />
                ) : null}
                <View style={styles.actions}>
                  {entry.status === "WAITING" || entry.status === "NOTIFIED" ? (
                    <Button
                      label="Start"
                      accessibilityLabel={`Start token ${entry.tokenNumber}`}
                      loading={isUpdating}
                      onPress={() => void handleStatusUpdate(entry, "IN_PROGRESS")}
                    />
                  ) : null}
                  {entry.status === "IN_PROGRESS" ? (
                    <Button
                      label="Complete"
                      accessibilityLabel={`Complete token ${entry.tokenNumber}`}
                      loading={isUpdating}
                      onPress={() => void handleStatusUpdate(entry, "COMPLETED")}
                    />
                  ) : null}
                  <Button
                    label="No-show"
                    accessibilityLabel={`Mark token ${entry.tokenNumber} as no-show`}
                    variant="secondary"
                    disabled={isUpdating}
                    onPress={() => void handleStatusUpdate(entry, "NO_SHOW")}
                  />
                  <Button
                    label="Remove"
                    accessibilityLabel={`Remove token ${entry.tokenNumber}`}
                    variant="secondary"
                    disabled={isUpdating}
                    onPress={() => setConfirmRemoveId(entry.id)}
                  />
                </View>
                {confirmRemoveId === entry.id ? (
                  <View style={styles.confirmBox}>
                    <Text style={styles.confirmText}>
                      Remove token {entry.tokenNumber}? Use this only for an entry made by mistake. Their ticket
                      will show as cancelled.
                    </Text>
                    <View style={styles.actions}>
                      <Button
                        label="Remove token"
                        accessibilityLabel={`Confirm removing token ${entry.tokenNumber}`}
                        variant="danger"
                        loading={isUpdating}
                        onPress={() => void handleStatusUpdate(entry, "CANCELLED", { reason: "Entered by mistake" })}
                      />
                      <Button
                        label="Keep"
                        accessibilityLabel={`Keep token ${entry.tokenNumber}`}
                        variant="secondary"
                        onPress={() => setConfirmRemoveId(null)}
                      />
                    </View>
                  </View>
                ) : null}
              </View>,
              // After the last row; one flat list keeps the bar's identity (and focus) when it moves.
              ...(i === entries.length - 1 && undoAt === entries.length ? [undoBar] : []),
            ];
          })}
        </View>
      )}

      {missed.length > 0 ? (
        <>
          <Text style={styles.sectionTitle} accessibilityRole="header">
            Missed today
          </Text>
          <View style={styles.list}>
            {missed.map((m, i) => {
              const placement = bringBackPlacement(m.missedAt);
              const label = placement === "original" ? "Bring back" : "Add to end of line";
              const note =
                placement === "original"
                  ? "Returns to their original place"
                  : "Missed over 30 minutes ago: gets a new token at the end";
              return (
                <View key={m.id} style={[styles.row, i > 0 && styles.rowDivider]}>
                  {/* One screen-reader item, not the bare token number then each Text (QM-141). */}
                  <View style={styles.rowTop} accessible accessibilityLabel={tokenRowLabel(m.tokenNumber, [m.patientName, note])}>
                    <Numeral size={28} style={styles.rowToken}>
                      {m.tokenNumber}
                    </Numeral>
                    <View style={styles.rowText}>
                      <Text style={styles.rowName}>{m.patientName}</Text>
                      <Text style={styles.rowMeta}>{note}</Text>
                    </View>
                  </View>
                  {/* Below the name, like the queue rows' actions, so the name keeps the full row width. */}
                  <View style={styles.actions}>
                    <Button
                      label={label}
                      accessibilityLabel={`${label}: token ${m.tokenNumber}`}
                      variant="secondary"
                      loading={updatingEntryId === m.id}
                      onPress={() =>
                        void handleStatusUpdate({ id: m.id, tokenNumber: m.tokenNumber, status: "NO_SHOW" }, "WAITING", {
                          isUndo: true,
                          placement,
                        })
                      }
                    />
                  </View>
                </View>
              );
            })}
          </View>
        </>
      ) : null}
    </View>
  );

  // QM-133: alerts don't go out until the clinic is approved, so the consent switch says so.
  const alertsNote = walkInAlertsNote(reviewStatus);
  const intake = (
    <View style={[styles.column, wide && styles.columnWide, styles.panel]}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        Add a walk-in
      </Text>
      {issued ? (
        <View style={styles.issued} accessibilityRole="summary">
          <Text style={styles.issuedLabel}>Token issued</Text>
          <Numeral size={56} style={styles.issuedToken}>
            {issued.tokenNumber}
          </Numeral>
          <Text style={styles.issuedText}>
            {issued.patientName}
            {issued.positionAhead === 0 ? ", next in line" : `, ${issued.positionAhead} ahead`}. Tell them their token
            number.
          </Text>
        </View>
      ) : null}
      <TextField ref={nameField} label="Name" value={patientName} onChangeText={setPatientName} autoComplete="off" />
      <TextField
        label="Phone number (optional)"
        hint="Needed only for SMS and WhatsApp alerts. Indian numbers don't need +91."
        value={phoneNumber}
        onChangeText={setPhoneNumber}
        keyboardType="phone-pad"
      />
      <TextField label="Age (optional)" value={ageText} onChangeText={setAgeText} keyboardType="number-pad" />
      <View style={styles.choiceGroup} accessibilityRole="radiogroup" accessibilityLabel="Gender (optional)">
        <Text style={styles.fieldLabel}>Gender (optional)</Text>
        <View style={styles.choices}>
          {GENDERS.map((g) => {
            const selected = gender === g;
            return (
              <Pressable
                key={g}
                style={[styles.choice, selected && styles.choiceSelected]}
                onPress={() => setGender(selected ? null : g)}
                accessibilityRole="radio"
                aria-checked={selected}
              >
                <Text style={[styles.choiceLabel, selected && styles.choiceLabelSelected]}>{GENDER_LABELS[g]}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <View style={styles.switchRow}>
        <View style={styles.switchText}>
          <Text style={styles.switchLabel}>{WALK_IN_ALERTS_SWITCH_TEXT}</Text>
          {alertsNote ? (
            // Read with the switch (its label ends with the note), so screen readers skip it here.
            <Text
              style={styles.switchNote}
              importantForAccessibility="no-hide-descendants"
              accessibilityElementsHidden
              aria-hidden
            >
              {alertsNote}
            </Text>
          ) : null}
        </View>
        <Switch
          value={smsConsent}
          onValueChange={setSmsConsent}
          accessibilityLabel={walkInAlertsLabel(alertsNote)}
          trackColor={{ true: colors.ink, false: colors.controlBorder }}
        />
      </View>
      {intakeError ? (
        <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
          {intakeError}
        </Text>
      ) : null}
      {duplicatePhone ? (
        <View style={styles.confirmBox}>
          <Text style={styles.confirmText} accessibilityRole="alert">
            Token {duplicatePhone.tokenNumber} already has this phone number today. Is this a different person, such as
            a family member sharing a phone?
          </Text>
          <View style={styles.actions}>
            <Button
              label="Issue another token"
              loading={submitting}
              onPress={() => void handleWalkInSubmit(true)}
            />
            <Button label="Cancel" variant="secondary" onPress={() => setDuplicatePhone(null)} />
          </View>
        </View>
      ) : (
        <Button
          label="Issue token"
          loadingLabel="Issuing token..."
          loading={submitting}
          onPress={() => void handleWalkInSubmit()}
        />
      )}
    </View>
  );

  return (
    <View style={styles.container}>
      {announcer}
      <LiveSyncBanner status={liveStatus} loadErrorShown={queueError !== null} />
      {error ? (
        <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      {accessLostNote ? (
        <Text style={styles.error} accessibilityRole="alert">
          {accessLostNote}
        </Text>
      ) : null}

      {locations.length > 1 ? (
        <View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel="Location">
          {locations.map((loc) => {
            const selected = selectedLocationId === loc.id;
            return (
              <Pressable
                key={loc.id}
                style={[styles.choice, selected && styles.choiceSelected]}
                onPress={() => pickLocation(loc.id)}
                accessibilityRole="radio"
                aria-checked={selected}
              >
                <Text style={[styles.choiceLabel, selected && styles.choiceLabelSelected]}>{loc.name}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {issuedElsewhereText ? (
        // Under the location picker the operator just used, so it is on screen on a phone too, where
        // the walk-in form is below the queue. Announced once when it appears (see
        // handleWalkInSubmit), so not a live region as well.
        <View style={[styles.confirmBox, styles.issuedElsewhere]}>
          <Text style={styles.confirmText}>{issuedElsewhereText}</Text>
          <View style={styles.actions}>
            <Button
              label="Dismiss"
              accessibilityLabel={`Dismiss: ${issuedElsewhereText}`}
              variant="secondary"
              onPress={() => {
                setIssuedElsewhere(null);
                nameField.current?.focus();
              }}
            />
          </View>
        </View>
      ) : null}

      {selectedLocation ? (
        <QueueDayControls
          location={selectedLocation}
          waitingCount={waitingCount}
          reviewStatus={reviewStatus}
          onAccessLost={handleAccessLost}
          onChanged={(updated) => {
            setLocations((list) => list.map((l) => (l.id === updated.id ? updated : l)));
            // A Close day or Reopen that lands after a switch reloads nothing: the reload is for the
            // location selected now, and only its own queue may show (QM-153).
            if (selection.isSelected(updated.id)) void loadLiveQueue(updated.id);
          }}
        />
      ) : null}
      {board}
      {wide ? (
        <View style={styles.columns}>
          {intake}
          <View style={styles.queueColumn}>{queue}</View>
        </View>
      ) : (
        <>
          {queue}
          {intake}
        </>
      )}
    </View>
  );
}

const GENDER_LABELS: Record<Gender, string> = { MALE: "Male", FEMALE: "Female", OTHER: "Other" };

const styles = StyleSheet.create({
  undoBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: space.m,
    backgroundColor: colors.ink,
    borderRadius: radius.row,
    paddingHorizontal: space.l,
    paddingVertical: space.m,
  },
  undoText: { fontFamily: fonts.medium, fontSize: type.body, color: colors.onInk, flexShrink: 1 },
  undoBarInList: { marginVertical: space.m },
  issued: {
    alignItems: "center",
    gap: space.xs,
    padding: space.l,
    borderRadius: radius.row,
    borderWidth: 2,
    borderColor: colors.tealText,
    backgroundColor: colors.paper,
  },
  issuedLabel: { fontFamily: fonts.semibold, fontSize: type.body, color: colors.tealText },
  issuedToken: { color: colors.ink },
  issuedText: { fontFamily: fonts.body, fontSize: type.body, lineHeight: 22, color: colors.ink, textAlign: "center" },
  confirmBox: { gap: space.s, marginTop: space.s, padding: space.m, borderRadius: radius.row, backgroundColor: colors.paper },
  issuedElsewhere: { marginTop: 0, borderWidth: 2, borderColor: colors.tealText },
  confirmText: { fontFamily: fonts.medium, fontSize: type.small, lineHeight: 20, color: colors.ink },
  container: { width: "100%", gap: space.l },
  center: { alignItems: "center", gap: space.m, paddingVertical: space.xl },
  board: {
    backgroundColor: colors.ink,
    borderRadius: radius.panel,
    padding: space.xl,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: space.l,
  },
  boardMain: { gap: 2, minWidth: 160, flexShrink: 1 },
  boardSide: { gap: space.s },
  boardLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.onInk },
  boardName: boardNameStyle,
  columns: { flexDirection: "row", gap: space.xl, alignItems: "flex-start" },
  column: { gap: space.m, minWidth: 0 },
  // Side by side only: stacked on a phone, flex: 1 (basis 0) would squeeze and clip each column.
  columnWide: { flex: 1 },
  queueColumn: { flex: 1.4, minWidth: 0 },
  panel: { backgroundColor: colors.surface, borderRadius: radius.panel, padding: space.l },
  queueHeader: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: space.m },
  headerActions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.s },
  textButton: { minHeight: 44, justifyContent: "center", paddingHorizontal: space.s },
  textButtonPressed: { opacity: 0.85 },
  textButtonLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink, textDecorationLine: "underline" },
  sectionTitle: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink },
  list: { backgroundColor: colors.surface, borderRadius: radius.row, paddingHorizontal: space.l },
  row: { paddingVertical: space.l, gap: space.m },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.line },
  rowTop: { flexDirection: "row", alignItems: "center", gap: space.m },
  rowToken: { minWidth: 44, textAlign: "center" },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  rowName: { fontFamily: fonts.semibold, fontSize: type.body, color: colors.ink },
  rowMeta: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  rowMetaLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space.s, rowGap: space.xs },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space.s },
  fieldLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink },
  choiceGroup: { gap: space.xs },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: space.s },
  choice: {
    minHeight: 44,
    paddingHorizontal: space.l,
    justifyContent: "center",
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: colors.controlBorder,
    backgroundColor: colors.surface,
  },
  choiceSelected: { backgroundColor: colors.ink, borderColor: colors.ink },
  choiceLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink },
  choiceLabelSelected: { color: colors.onInk },
  switchRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.m, minHeight: 44 },
  switchText: { flex: 1, gap: space.xs },
  switchLabel: { fontFamily: fonts.body, fontSize: type.small, color: colors.ink },
  switchNote: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  muted: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted, textAlign: "center" },
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
});
