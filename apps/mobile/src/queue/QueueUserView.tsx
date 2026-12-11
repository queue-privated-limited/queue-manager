import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef } from "react";
import { ActivityIndicator, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { LOCATION_SEARCH_MAX_LENGTH, MAX_ACTIVE_TICKETS, type QueueEntryDto } from "@qm/shared";
import { apiFetch } from "../api/client";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";
import { Button, Numeral, StatusPill, TextField, useRevealInScreen } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { useQueueLiveSync, type LiveRefresh } from "./useQueueLiveSync";
import { LiveSyncBanner } from "./LiveSyncBanner";
import { ringProgress } from "./ringProgress";
import { TokenRing } from "./TokenRing";
import { alertNote, buildJoinRequest, DEFAULT_ALERTS_ON, joinFailure } from "./joinRequest";
import { useAnnouncer } from "../ui/useAnnouncer";
import { announcement, formatVisitDate, recentVisits, visitOutcome } from "./outcome";
import { statusPill } from "../ui/statusPill";
import {
  CLINIC_SEARCH_DEBOUNCE_MS,
  clinicCountMessage,
  clinicListPath,
  noMatchesMessage,
  normalizeSearch,
  onlyOwnClinicsMessage,
  readClinicPage,
} from "./clinicList";
import { clinicListRereadRequests, createClinicListRefresher } from "./clinicListRefresh";
import { createClinicListStore, type FetchClinicPage } from "./clinicListStore";
import { createLatestRequestGuard } from "./latestRequest";
import { eventTouchesClinicList, watchedLocationIds } from "./watchedLocations";
import { useCalledSignal } from "./useCalledSignal";
import { BrowserAlertsControl } from "./BrowserAlertsControl";
import { aheadCountLabel, aheadOfYouText, joinAlertsLabel, leaveQueueLabel, stayInQueueLabel } from "./ticketLabels";

const ACTIVE = ["WAITING", "NOTIFIED", "IN_PROGRESS"];

function createIdempotencyKey(locationId: string): string {
  return `qm-${locationId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function readApiErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    return body?.error?.message || fallback;
  } catch {
    return fallback;
  }
}

/**
 * First "people ahead" seen per entry: the ring's starting point (see ringProgress). Kept at
 * module level so it survives tab switches (the view unmounts); it resets on a full reload.
 */
const firstSeenAhead = new Map<string, number>();

const CLINIC_LOAD_FAILED = {
  first: "Couldn't load clinics. Try again in a moment.",
  more: "Couldn't load more clinics. Try again.",
  refresh: "Couldn't refresh clinics.",
} as const;

/** One page of open clinics through the app's API client (timeouts, retries, wake banner). */
const fetchClinicPage: FetchClinicPage = async ({ search, cursor, limit, purpose }) => {
  try {
    const res = await apiFetch(`${API_BASE_URL}${clinicListPath({ search, cursor, limit })}`);
    if (!res.ok) return { ok: false, message: await readApiErrorMessage(res, CLINIC_LOAD_FAILED[purpose]) };
    return { ok: true, page: readClinicPage(await res.json(), search) };
  } catch {
    return { ok: false, message: "No connection. Check your internet and try again." };
  }
};

/**
 * Visitor's queue (QM-53): the token ring for an active entry, then open clinics as rows, with
 * search and "Show more" (QM-86).
 */
export function QueueUserView() {
  const { user, authFetch } = useAuth();
  const signedIn = Boolean(user);
  const [entries, setEntries] = useState<QueueEntryDto[]>([]);
  const [loading, setLoading] = useState(true);
  // `from` says who may clear it: a failed load is cleared by the next load that works, and a
  // failed join or leave stays until the visitor acts again, whatever re-reads run meanwhile.
  const [error, setError] = useState<{ from: "load" | "action"; message: string } | null>(null);
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  // QM-64: leaving loses your place, so it asks first.
  const [confirmLeaveId, setConfirmLeaveId] = useState<string | null>(null);
  // QM-111: a failed leave is reported inside the confirmation, where the visitor is looking. The
  // screen's error box is at the top, which on a phone is scrolled out of view by then.
  const [leaveError, setLeaveError] = useState<{ entryId: string; message: string } | null>(null);
  // QM-74: holding the most tickets allowed is reported beside the Join button that was tapped.
  const [joinError, setJoinError] = useState<{ locationId: string; message: string } | null>(null);
  // Read when a leave fails: the visitor may have tapped Stay while it was still running.
  const confirmLeaveIdRef = useRef(confirmLeaveId);
  confirmLeaveIdRef.current = confirmLeaveId;
  /**
   * A failed leave shows in its confirmation if that is still on screen, otherwise at the top. The
   * box can be gone with confirmLeaveId still set: a refresh that moved the ticket on (called, say)
   * no longer renders it, and its ref is then empty.
   */
  const reportLeaveFailure = (entryId: string, message: string) => {
    if (confirmLeaveIdRef.current === entryId && confirmLeaveRef.current) setLeaveError({ entryId, message });
    else setError({ from: "action", message });
  };
  const confirmLeaveRef = useRef<ComponentRef<typeof View>>(null);
  const reveal = useRevealInScreen();
  /**
   * What the confirmation last scrolled into view for: the ticket, and the failure shown in it
   * (QM-111). It scrolls when it opens and again when a failure makes it taller, but a live refresh
   * that only moves it does not pull the screen back.
   */
  const revealedLeave = useRef<string | null>(null);
  useEffect(() => {
    if (confirmLeaveId === null) revealedLeave.current = null;
  }, [confirmLeaveId]);
  const revealLeaveConfirm = () => {
    if (confirmLeaveId === null) return;
    const shown = `${confirmLeaveId}\n${leaveError?.entryId === confirmLeaveId ? leaveError.message : ""}`;
    if (revealedLeave.current === shown) return;
    revealedLeave.current = shown;
    reveal(confirmLeaveRef.current);
  };
  const [alertsOn, setAlertsOn] = useState(DEFAULT_ALERTS_ON);
  // QM-86: what is typed, and the search actually sent once typing pauses.
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState("");
  // The list's state and its loads live in a store, so a search, "Show more" and a quiet
  // refresh can never overtake one another between renders (see clinicListStore).
  const [clinicStore] = useState(() => createClinicListStore(fetchClinicPage));
  const clinics = useSyncExternalStore(clinicStore.subscribe, clinicStore.getState, clinicStore.getState);
  // QM-102: a busy queue re-reads the list at most once every 15 s per page, not on every update.
  const [clinicRefresher] = useState(() =>
    createClinicListRefresher(clinicStore.refresh, () => clinicListRereadRequests(clinicStore.getState())),
  );
  useEffect(() => () => clinicRefresher.stop(), [clinicRefresher]);
  const searchInput = useRef<ComponentRef<typeof TextInput>>(null);

  // A join, a leave and the live sync can each start a load; only the newest one's answer is shown.
  const [ticketRequests] = useState(createLatestRequestGuard);

  /** The visitor's own tickets. Also run by the live sync. */
  const loadData = useCallback(async () => {
    if (!signedIn) {
      setLoading(false);
      return;
    }
    const request = ticketRequests.start();
    try {
      const myRes = await authFetch(`/queue/my`);
      if (!ticketRequests.isCurrent(request)) return;
      if (!myRes.ok) {
        setError({ from: "load", message: "Couldn't load your queue. Try again in a moment." });
        return;
      }
      const myData = (await myRes.json()) as { entries: QueueEntryDto[] };
      if (!ticketRequests.isCurrent(request)) return;
      for (const e of myData.entries ?? []) {
        if (!firstSeenAhead.has(e.id)) firstSeenAhead.set(e.id, e.positionAhead);
      }
      setEntries(myData.entries ?? []);
      // Cleared only here, so a load that keeps failing in the background does not blink the
      // message away and announce it again on every re-read.
      setError((shown) => (shown?.from === "load" ? null : shown));
    } catch {
      if (ticketRequests.isCurrent(request)) {
        setError({ from: "load", message: "No connection. Check your internet and try again." });
      }
    } finally {
      setLoading(false);
    }
  }, [signedIn, ticketRequests]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // First page of open clinics for the search. A newer search drops this one's answer.
  useEffect(() => {
    if (signedIn) void clinicStore.load(search);
  }, [signedIn, search, clinicStore]);

  /**
   * After a join or a leave: the visitor's tickets, and the clinics on screen re-read in place, so
   * one that closed drops out without losing the search or the rows loaded.
   */
  const refresh = useCallback(async () => {
    await Promise.all([loadData(), clinicRefresher.now()]);
  }, [loadData, clinicRefresher]);

  /**
   * What the live sync re-reads: always the visitor's tickets. The public clinic list is re-read
   * as well only for a queue update at a clinic where they hold an active ticket, as before
   * QM-90. Catch-ups, periodic checks and updates from clinics listened to only because a visit
   * ended there (QM-91) leave the list alone, so they add no requests to it. A burst of updates
   * re-reads it at most once every 15 s per page shown (QM-102).
   */
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const syncRefresh = useCallback(
    async (request: LiveRefresh) => {
      if (!eventTouchesClinicList(request, entriesRef.current)) return loadData();
      await Promise.all([loadData(), clinicRefresher.afterQueueUpdate()]);
    },
    [loadData, clinicRefresher],
  );

  // Wait for a pause in typing before searching.
  useEffect(() => {
    const next = normalizeSearch(searchText);
    if (next === search) return;
    const timer = setTimeout(() => setSearch(next), CLINIC_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchText, search]);

  function clearSearch() {
    setSearchText("");
    setSearch("");
    searchInput.current?.focus();
  }

  // QM-63: announce being called, and how a visit ended, when a refresh shows the change.
  const announcedFrom = useRef<QueueEntryDto[] | null>(null);
  const { announce, region: announcer } = useAnnouncer("assertive");
  useEffect(() => {
    if (loading) return;
    const message = announcement(announcedFrom.current ?? [], entries);
    announcedFrom.current = entries;
    if (message) announce(message);
  }, [entries, loading, announce]);
  // QM-68: vibrate, title the tab and notify once per call.
  const { alertState, askForAlerts } = useCalledSignal(entries, !loading);

  const activeEntries = entries.filter((e) => ACTIVE.includes(e.status));
  // The cap note goes once a ticket ends, however it ends (a leave, the desk, Close day).
  const belowCap = activeEntries.length < MAX_ACTIVE_TICKETS;
  useEffect(() => {
    if (belowCap) setJoinError(null);
  }, [belowCap]);
  // Joining where you already hold a ticket can only fail, so don't offer it.
  const isJoinable = (loc: { id: string }) => !activeEntries.some((e) => e.locationId === loc.id);
  const joinable = clinics.rows.filter(isJoinable);
  // What "Show more" added to the rows on screen: the visitor's own clinic is not one of them.
  const addedShown = clinics.addedIds ? joinable.filter((loc) => clinics.addedIds?.includes(loc.id)).length : undefined;
  const hasMore = clinics.nextCursor !== null;
  const hidden = clinics.rows.length - joinable.length;
  const countMessage = clinicCountMessage({ count: joinable.length, hasMore, search: clinics.search });

  // QM-86: read out the result of a search and of "Show more". The first, unsearched load is
  // not announced: it is the screen's ordinary content.
  const { announce: announceClinics, region: clinicAnnouncer } = useAnnouncer("polite");
  const announcedSeq = useRef(0);
  const announcedSearch = useRef("");
  useEffect(() => {
    if (loading || clinics.status !== "ready" || clinics.seq === announcedSeq.current) return;
    const searchChanged = clinics.search !== announcedSearch.current;
    announcedSeq.current = clinics.seq;
    announcedSearch.current = clinics.search;
    if (addedShown === undefined && !searchChanged) return;
    announceClinics(clinicCountMessage({ count: joinable.length, hasMore, search: clinics.search, added: addedShown, hidden }));
  }, [loading, clinics, joinable.length, addedShown, hidden, hasMore, announceClinics]);

  // QM-90, QM-91: every clinic whose desk can change what is shown here, not one active ticket's.
  const watchedIds = useMemo(() => watchedLocationIds(entries), [entries]);
  const liveStatus = useQueueLiveSync({
    enabled: signedIn,
    authFetch,
    locationIds: watchedIds,
    onRefresh: syncRefresh,
  });

  async function handleJoin(locationId: string) {
    if (!signedIn) return;
    setError(null);
    setJoinError(null);
    setJoiningId(locationId);
    try {
      const res = await authFetch(`/queue/join`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(buildJoinRequest(locationId, alertsOn, createIdempotencyKey(locationId))),
      });
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        const failure = joinFailure(body, "Couldn't join the queue. You may already have an active token.");
        if (failure.atClinic) setJoinError({ locationId, message: failure.message });
        else setError({ from: "action", message: failure.message });
        return;
      }
      await refresh();
    } catch {
      setError({ from: "action", message: "No connection. Check your internet and try joining again." });
    } finally {
      setJoiningId(null);
    }
  }

  async function handleCancel(entryId: string) {
    if (!signedIn) return;
    setLeaveError(null);
    setCancellingId(entryId);
    try {
      const res = await authFetch(`/queue/${entryId}/cancel`, {
        method: "POST",
      });
      if (!res.ok) {
        reportLeaveFailure(entryId, await readApiErrorMessage(res, "Couldn't leave the queue."));
        return;
      }
      await refresh();
    } catch {
      reportLeaveFailure(entryId, "No connection. Check your internet and try again.");
    } finally {
      setCancellingId(null);
    }
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.ink} />
        <Text style={styles.muted}>Loading your queue...</Text>
      </View>
    );
  }

  const outcome = visitOutcome(entries);
  const history = recentVisits(entries, 5);

  return (
    <View style={styles.container}>
      {announcer}
      {clinicAnnouncer}
      <LiveSyncBanner status={liveStatus} loadErrorShown={error?.from === "load"} />
      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
            {error.message}
          </Text>
          <Button
            label="Try again"
            variant="secondary"
            onPress={() => {
              // A failed join or leave is not cleared by a load, so the tap clears it.
              setError(null);
              void loadData();
            }}
          />
        </View>
      ) : null}

      {outcome ? (
        <View style={[styles.notice, outcome.status === "NO_SHOW" && styles.noticeAttention]}>
          <Text style={styles.noticeTitle} accessibilityRole="header">
            {outcome.title}
          </Text>
          <Text style={styles.noticeText}>{outcome.body}</Text>
        </View>
      ) : null}

      {activeEntries.map((entry) =>
        entry.status === "IN_PROGRESS" ? (
          // QM-63: being called is the moment that matters most, so it takes over the ticket.
          <View key={entry.id} style={[styles.ticket, styles.yourTurn]}>
            <Text style={styles.place} accessibilityRole="header">
              {entry.locationName ?? "Your queue"}
            </Text>
            <View
              style={styles.yourTurnBody}
              accessible
              accessibilityLabel={`It's your turn. Token ${entry.tokenNumber}. Go to the counter now.`}
            >
              <Text style={styles.yourTurnTitle}>It's your turn</Text>
              <Numeral size={type.display.l}>{entry.tokenNumber}</Numeral>
              <Text style={styles.yourTurnLead}>Go to the counter now.</Text>
            </View>
          </View>
        ) : (
        <View key={entry.id} style={styles.ticket}>
          <Text style={styles.place} accessibilityRole="header">
            {entry.locationName ?? "Your queue"}
          </Text>
          <TokenRing
            tokenNumber={entry.tokenNumber}
            aheadNow={entry.positionAhead}
            progress={ringProgress({
              firstSeenAhead: firstSeenAhead.get(entry.id) ?? entry.positionAhead,
              aheadNow: entry.positionAhead,
              status: entry.status,
            })}
          />
          {/* Live region on the visible count, so position changes are announced on web too. One item for
              screen readers, "3 people ahead of you", not the bare "3" then the words; the ring above
              leaves the count out, so it is read once (QM-141). Atomic, so on web a change is announced as
              "2 people ahead of you", not just the changed "2". */}
          <View
            style={styles.aheadRow}
            accessible
            accessibilityLabel={aheadCountLabel(entry.positionAhead)}
            accessibilityLiveRegion="polite"
            aria-live="polite"
            accessibilityAtomic
          >
            <Numeral size={type.display.s}>{entry.positionAhead}</Numeral>
            <Text style={styles.aheadLabel}>{aheadOfYouText(entry.positionAhead)}</Text>
          </View>
          <StatusPill status={entry.status} style={styles.centered} />
          <Text style={styles.muted}>{alertNote(entry.smsConsent)}</Text>
          <BrowserAlertsControl state={alertState} onAllow={askForAlerts} />
          {confirmLeaveId === entry.id ? (
            // QM-97: on a phone this opened below the fold, hiding "Stay in the queue". It scrolls into
            // view when it opens and when a failure is added (see revealLeaveConfirm).
            <View style={styles.confirmBox} ref={confirmLeaveRef} onLayout={revealLeaveConfirm}>
              <Text style={styles.confirmText}>
                Leave the queue? You'll lose token {entry.tokenNumber} and your place in line.
              </Text>
              {leaveError?.entryId === entry.id ? (
                <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
                  {leaveError.message}
                </Text>
              ) : null}
              <Button
                label="Leave queue"
                accessibilityLabel={leaveQueueLabel(entry)}
                loadingLabel="Leaving..."
                variant="danger"
                loading={cancellingId === entry.id}
                onPress={() => void handleCancel(entry.id)}
                style={styles.leave}
              />
              <Button
                label="Stay in the queue"
                accessibilityLabel={stayInQueueLabel(entry)}
                variant="secondary"
                onPress={() => {
                  setConfirmLeaveId(null);
                  setLeaveError(null);
                }}
                style={styles.leave}
              />
            </View>
          ) : (
            <Button
              label="Leave queue"
              accessibilityLabel={leaveQueueLabel(entry)}
              variant="secondary"
              onPress={() => {
                setLeaveError(null);
                setConfirmLeaveId(entry.id);
              }}
              style={styles.leave}
            />
          )}
        </View>
        ),
      )}

      <Text style={styles.sectionTitle} accessibilityRole="header">
        {activeEntries.length === 0 ? "Join a queue" : "Other open queues"}
      </Text>
      <View style={styles.searchRow}>
        <TextField
          ref={searchInput}
          label="Search clinics"
          hint="By name, area, road or landmark"
          accessibilityLabel="Search clinics by name or address"
          value={searchText}
          onChangeText={setSearchText}
          maxLength={LOCATION_SEARCH_MAX_LENGTH}
          inputMode="search"
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          containerStyle={styles.searchField}
        />
        {searchText ? (
          <Button label="Clear" accessibilityLabel="Clear search" variant="secondary" onPress={clearSearch} style={styles.searchClear} />
        ) : null}
      </View>

      {clinics.status === "loading" ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.ink} />
          <Text style={styles.muted}>{clinics.search ? "Searching clinics..." : "Loading clinics..."}</Text>
        </View>
      ) : clinics.status === "error" ? (
        <View style={styles.errorBox}>
          <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
            {clinics.error}
          </Text>
          <Button label="Try again" variant="secondary" onPress={() => void clinicStore.load(clinics.search)} />
        </View>
      ) : (
        <>
          {joinable.length > 0 ? (
            <>
              <View style={styles.switchRow}>
                <View style={styles.switchText}>
                  <Text style={styles.rowTitle}>Text me when my turn is near</Text>
                  <Text style={styles.rowMuted}>
                    SMS and WhatsApp to the phone number on your profile, for the next queue you join
                  </Text>
                </View>
                <Switch
                  value={alertsOn}
                  onValueChange={setAlertsOn}
                  accessibilityLabel={joinAlertsLabel(joinable.map((loc) => loc.name), hasMore)}
                  trackColor={{ true: colors.ink, false: colors.controlBorder }}
                />
              </View>
              <View style={styles.list}>
                {joinable.map((loc, i) => (
                  <View key={loc.id} style={[styles.row, i > 0 && styles.rowDivider]}>
                    <View style={styles.rowText}>
                      <Text style={styles.rowTitle}>{loc.name}</Text>
                      {loc.address ? <Text style={styles.rowMuted}>{loc.address}</Text> : null}
                      {joinError?.locationId === loc.id ? (
                        <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
                          {joinError.message}
                        </Text>
                      ) : null}
                    </View>
                    <Button
                      label="Join queue"
                      accessibilityLabel={`Join queue at ${loc.name}`}
                      loadingLabel="Joining..."
                      loading={joiningId === loc.id}
                      onPress={() => void handleJoin(loc.id)}
                    />
                  </View>
                ))}
              </View>
              <Text style={styles.muted}>{countMessage}</Text>
            </>
          ) : hasMore ? (
            // Every row loaded so far is a clinic the visitor already holds a ticket at.
            <Text style={styles.muted}>
              {clinics.rows.length === 1 ? "The only clinic loaded so far is the one" : "The clinics loaded so far are ones"} you
              already have a ticket at. Show more to see others.
            </Text>
          ) : clinics.search ? (
            <View style={styles.emptyBox}>
              <Text style={styles.muted}>
                {hidden > 0
                  ? onlyOwnClinicsMessage(clinics.search)
                  : `${noMatchesMessage(clinics.search)} Check the spelling, or try an area or road name.`}
              </Text>
              <Button label="Clear search" variant="secondary" onPress={clearSearch} />
            </View>
          ) : (
            <Text style={styles.muted}>
              {activeEntries.length > 0 ? "No other queues are open right now." : "No queues are open right now. Check back later."}
            </Text>
          )}
          {hasMore ? (
            <Button
              label="Show more clinics"
              loadingLabel="Loading more clinics..."
              variant="secondary"
              loading={clinics.loadingMore}
              onPress={() => void clinicStore.showMore()}
            />
          ) : null}
          {clinics.moreError ? (
            <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
              {clinics.moreError}
            </Text>
          ) : null}
        </>
      )}

      {history.length > 0 ? (
        <>
          <Text style={styles.sectionTitle} accessibilityRole="header">
            Recent visits
          </Text>
          <View style={styles.list}>
            {history.map((v, i) => (
              <View
                key={v.id}
                style={[styles.row, i > 0 && styles.rowDivider]}
                accessible
                accessibilityLabel={`${formatVisitDate(v.queueDate)}, ${v.locationName ?? "Queue"}, token ${v.tokenNumber}, ${statusPill(v.status).label}`}
              >
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle}>{v.locationName ?? "Queue"}</Text>
                  <Text style={styles.rowMuted}>
                    {formatVisitDate(v.queueDate)}, token {v.tokenNumber}
                  </Text>
                </View>
                <StatusPill status={v.status} />
              </View>
            ))}
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { width: "100%", gap: space.l },
  center: { padding: space.xl, alignItems: "center", gap: space.s },
  ticket: {
    backgroundColor: colors.surface,
    borderRadius: radius.panel,
    padding: space.xl,
    alignItems: "center",
    gap: space.m,
  },
  place: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink, textAlign: "center" },
  aheadRow: { flexDirection: "row", alignItems: "baseline", gap: space.s },
  aheadLabel: { fontFamily: fonts.medium, fontSize: type.body, color: colors.ink },
  leave: { alignSelf: "stretch" },
  confirmBox: { alignSelf: "stretch", gap: space.s, padding: space.m, borderRadius: radius.row, backgroundColor: colors.paper },
  confirmText: { fontFamily: fonts.medium, fontSize: type.body, lineHeight: 22, color: colors.ink, textAlign: "center" },
  sectionTitle: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink, marginTop: space.s },
  list: { backgroundColor: colors.surface, borderRadius: radius.row, paddingHorizontal: space.l },
  row: { flexDirection: "row", alignItems: "center", gap: space.m, paddingVertical: space.l, flexWrap: "wrap" },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.line },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.m,
    backgroundColor: colors.surface,
    borderRadius: radius.row,
    paddingHorizontal: space.l,
    paddingVertical: space.m,
    minHeight: 56,
  },
  // flex: 1 starts the text at zero width, so this minimum is what makes the row wrap: on a phone a long
  // clinic name keeps the full width and the button or pill moves below it, instead of the name breaking mid-word (QM-99).
  // List rows only: the switch row doesn't wrap, so it uses switchText and no minimum.
  rowText: { flex: 1, minWidth: 240, gap: 2 },
  switchText: { flex: 1, gap: 2 },
  rowTitle: { fontFamily: fonts.semibold, fontSize: type.body, color: colors.ink },
  muted: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted, textAlign: "center" },
  rowMuted: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  centered: { alignSelf: "center" },
  errorBox: { gap: space.s, alignItems: "flex-start" },
  searchRow: { flexDirection: "row", alignItems: "flex-end", gap: space.s, flexWrap: "wrap" },
  searchField: { flex: 1, minWidth: 200 },
  searchClear: { marginBottom: space.xl },
  emptyBox: { gap: space.m, alignItems: "center" },
  // Present for screen readers, invisible on screen (web live region, QM-63).
  notice: { backgroundColor: colors.surface, borderRadius: radius.row, padding: space.l, borderLeftWidth: 4, borderLeftColor: colors.controlBorder },
  noticeAttention: { borderLeftColor: colors.rose },
  noticeTitle: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink, marginBottom: space.xs },
  noticeText: { fontFamily: fonts.body, fontSize: type.body, lineHeight: 22, color: colors.ink },
  yourTurn: { borderWidth: 3, borderColor: colors.tealText }, // tealText: 3:1+ on surface; the bright teal is not
  yourTurnBody: { alignItems: "center", gap: space.s },
  yourTurnTitle: { fontFamily: fonts.semibold, fontSize: type.heading, color: colors.tealText, textAlign: "center" },
  yourTurnLead: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink, textAlign: "center" },
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
});
