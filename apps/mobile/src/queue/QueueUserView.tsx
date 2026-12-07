import { useCallback, useEffect, useRef, useState, type ComponentRef } from "react";
import { ActivityIndicator, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { LOCATION_SEARCH_MAX_LENGTH, type QueueEntryDto, type ServiceLocationDto } from "@qm/shared";
import { apiFetch } from "../api/client";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";
import { Button, Numeral, StatusPill, TextField } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { useQueueLiveSync } from "./useQueueLiveSync";
import { LiveSyncBanner } from "./LiveSyncBanner";
import { ringProgress } from "./ringProgress";
import { TokenRing } from "./TokenRing";
import { alertNote, buildJoinRequest, DEFAULT_ALERTS_ON } from "./joinRequest";
import { useAnnouncer } from "../ui/useAnnouncer";
import { announcement, formatVisitDate, recentVisits, visitOutcome } from "./outcome";
import { statusPill } from "../ui/statusPill";
import { createLatestRequestGuard } from "./latestRequest";
import {
  appendClinics,
  CLINIC_SEARCH_DEBOUNCE_MS,
  clinicCountMessage,
  clinicListPath,
  noMatchesMessage,
  normalizeSearch,
  readClinicPage,
  refreshPageSizes,
} from "./clinicList";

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

/**
 * The open clinics on screen (QM-86). `search` is the search these rows answer; `added` is set by
 * "Show more" and `seq` goes up with every load, so each result is announced once.
 */
type ClinicList = {
  status: "loading" | "error" | "ready";
  rows: ServiceLocationDto[];
  nextCursor: string | null;
  search: string;
  added?: number;
  seq: number;
  error?: string;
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
  const [error, setError] = useState<string | null>(null);
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  // QM-64: leaving loses your place, so it asks first.
  const [confirmLeaveId, setConfirmLeaveId] = useState<string | null>(null);
  const [alertsOn, setAlertsOn] = useState(DEFAULT_ALERTS_ON);
  // QM-86: what is typed, and the search actually sent once typing pauses.
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState("");
  const [clinics, setClinics] = useState<ClinicList>({ status: "loading", rows: [], nextCursor: null, search: "", seq: 0 });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const clinicRequests = useRef(createLatestRequestGuard()).current;
  const searchInput = useRef<ComponentRef<typeof TextInput>>(null);

  /** The visitor's own tickets. Also run on every live update. */
  const loadData = useCallback(async () => {
    if (!signedIn) {
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const myRes = await authFetch(`/queue/my`);
      if (!myRes.ok) {
        setError("Couldn't load your queue. Try again in a moment.");
        return;
      }
      const myData = (await myRes.json()) as { entries: QueueEntryDto[] };
      for (const e of myData.entries ?? []) {
        if (!firstSeenAhead.has(e.id)) firstSeenAhead.set(e.id, e.positionAhead);
      }
      setEntries(myData.entries ?? []);
    } catch {
      setError("No connection. Check your internet and try again.");
    } finally {
      setLoading(false);
    }
  }, [signedIn]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  /** First page of open clinics for a search. A newer search drops this one's answer. */
  const loadClinics = useCallback(
    async (forSearch: string) => {
      const request = clinicRequests.start();
      setLoadingMore(false);
      setMoreError(null);
      setClinics((prev) => ({ status: "loading", rows: [], nextCursor: null, search: forSearch, seq: prev.seq }));
      const fail = (message: string) =>
        setClinics((prev) => ({ status: "error", rows: [], nextCursor: null, search: forSearch, seq: prev.seq, error: message }));
      try {
        const res = await apiFetch(`${API_BASE_URL}${clinicListPath({ search: forSearch })}`);
        if (!clinicRequests.isCurrent(request)) return;
        if (!res.ok) {
          const message = await readApiErrorMessage(res, "Couldn't load clinics. Try again in a moment.");
          if (clinicRequests.isCurrent(request)) fail(message);
          return;
        }
        const page = readClinicPage(await res.json());
        if (!clinicRequests.isCurrent(request)) return;
        setClinics((prev) => ({
          status: "ready",
          rows: appendClinics([], page.locations),
          nextCursor: page.nextCursor,
          search: forSearch,
          seq: prev.seq + 1,
        }));
      } catch {
        if (clinicRequests.isCurrent(request)) fail("No connection. Check your internet and try again.");
      }
    },
    [clinicRequests],
  );

  useEffect(() => {
    if (signedIn) void loadClinics(search);
  }, [signedIn, search, loadClinics]);

  // The newest list state, for refreshes started by a live update rather than by a render.
  const clinicsNow = useRef({ clinics, loadingMore });
  clinicsNow.current = { clinics, loadingMore };

  /**
   * Re-read the rows on screen in place, so a clinic that closed or switched off drops out and
   * one that opened appears, without losing the search or the visitor's place in the list. It is
   * quiet: no spinner and no announcement, and on failure the rows stay as they were. A search or
   * "Show more" already under way is newer than this, so it is left alone.
   */
  const refreshClinics = useCallback(async () => {
    const { clinics: shown, loadingMore: busy } = clinicsNow.current;
    if (shown.status !== "ready" || busy) return;
    const request = clinicRequests.start();
    try {
      let rows: ServiceLocationDto[] = [];
      let cursor: string | null = null;
      // At least one request, so an empty list can fill when a clinic opens.
      const sizes = refreshPageSizes(Math.max(shown.rows.length, 1));
      for (const [index, limit] of sizes.entries()) {
        const res = await apiFetch(`${API_BASE_URL}${clinicListPath({ search: shown.search, cursor, limit })}`);
        if (!clinicRequests.isCurrent(request) || !res.ok) return;
        const page = readClinicPage(await res.json());
        if (!clinicRequests.isCurrent(request)) return;
        rows = appendClinics(rows, page.locations);
        cursor = page.nextCursor;
        if (!cursor || index === sizes.length - 1) break;
      }
      setClinics((prev) => ({ ...prev, rows, nextCursor: cursor, added: undefined }));
    } catch {
      // Keep the rows already shown; the next live update or search tries again.
    }
  }, [clinicRequests]);

  /** After a live update, a join or a leave: the visitor's tickets and the clinics on screen. */
  const refresh = useCallback(async () => {
    await Promise.all([loadData(), refreshClinics()]);
  }, [loadData, refreshClinics]);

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

  async function showMore() {
    const { nextCursor, search: forSearch } = clinics;
    if (clinics.status !== "ready" || !nextCursor || loadingMore) return;
    const request = clinicRequests.start();
    setLoadingMore(true);
    setMoreError(null);
    try {
      const res = await apiFetch(`${API_BASE_URL}${clinicListPath({ search: forSearch, cursor: nextCursor })}`);
      if (!clinicRequests.isCurrent(request)) return;
      if (!res.ok) {
        const message = await readApiErrorMessage(res, "Couldn't load more clinics. Try again.");
        if (clinicRequests.isCurrent(request)) setMoreError(message);
        return;
      }
      const page = readClinicPage(await res.json());
      if (!clinicRequests.isCurrent(request)) return;
      setClinics((prev) => {
        const rows = appendClinics(prev.rows, page.locations);
        return { ...prev, rows, nextCursor: page.nextCursor, added: rows.length - prev.rows.length, seq: prev.seq + 1 };
      });
    } catch {
      if (clinicRequests.isCurrent(request)) setMoreError("No connection. Check your internet and try again.");
    } finally {
      if (clinicRequests.isCurrent(request)) setLoadingMore(false);
    }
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

  const activeLocationId = entries.find((e) => ACTIVE.includes(e.status))?.locationId ?? null;

  const activeEntries = entries.filter((e) => ACTIVE.includes(e.status));
  // Joining where you already hold a ticket can only fail, so don't offer it.
  const joinable = clinics.rows.filter((loc) => !activeEntries.some((e) => e.locationId === loc.id));
  const hasMore = clinics.nextCursor !== null;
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
    if (clinics.added === undefined && !searchChanged) return;
    announceClinics(clinicCountMessage({ count: joinable.length, hasMore, search: clinics.search, added: clinics.added }));
  }, [loading, clinics, joinable.length, hasMore, announceClinics]);

  const liveStatus = useQueueLiveSync({
    enabled: Boolean(signedIn && activeLocationId),
    authFetch,
    locationId: activeLocationId,
    onRefresh: refresh,
  });

  async function handleJoin(locationId: string) {
    if (!signedIn) return;
    setError(null);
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
        setError(await readApiErrorMessage(res, "Couldn't join the queue. You may already have an active token."));
        return;
      }
      await refresh();
    } catch {
      setError("No connection. Check your internet and try joining again.");
    } finally {
      setJoiningId(null);
    }
  }

  async function handleCancel(entryId: string) {
    if (!signedIn) return;
    setError(null);
    setCancellingId(entryId);
    try {
      const res = await authFetch(`/queue/${entryId}/cancel`, {
        method: "POST",
      });
      if (!res.ok) {
        setError(await readApiErrorMessage(res, "Couldn't leave the queue."));
        return;
      }
      await refresh();
    } catch {
      setError("No connection. Check your internet and try again.");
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
      <LiveSyncBanner status={liveStatus} />
      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
            {error}
          </Text>
          <Button label="Try again" variant="secondary" onPress={() => void loadData()} />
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
          {/* Live region on the visible count, so position changes are announced on web too. */}
          <View style={styles.aheadRow} accessibilityLiveRegion="polite" aria-live="polite">
            <Numeral size={type.display.s}>{entry.positionAhead}</Numeral>
            <Text style={styles.aheadLabel}>
              {entry.positionAhead === 1 ? "person ahead of you" : "people ahead of you"}
            </Text>
          </View>
          <StatusPill status={entry.status} style={styles.centered} />
          <Text style={styles.muted}>{alertNote(entry.smsConsent)}</Text>
          {confirmLeaveId === entry.id ? (
            <View style={styles.confirmBox}>
              <Text style={styles.confirmText}>
                Leave the queue? You'll lose token {entry.tokenNumber} and your place in line.
              </Text>
              <Button
                label="Leave queue"
                loadingLabel="Leaving..."
                variant="danger"
                loading={cancellingId === entry.id}
                onPress={() => void handleCancel(entry.id)}
                style={styles.leave}
              />
              <Button label="Stay in the queue" variant="secondary" onPress={() => setConfirmLeaveId(null)} style={styles.leave} />
            </View>
          ) : (
            <Button
              label="Leave queue"
              variant="secondary"
              onPress={() => setConfirmLeaveId(entry.id)}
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
          <Button label="Try again" variant="secondary" onPress={() => void loadClinics(clinics.search)} />
        </View>
      ) : (
        <>
          {joinable.length > 0 ? (
            <>
              <View style={styles.switchRow}>
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle}>Text me when my turn is near</Text>
                  <Text style={styles.rowMuted}>
                    SMS and WhatsApp to the phone number on your profile, for the next queue you join
                  </Text>
                </View>
                <Switch
                  value={alertsOn}
                  onValueChange={setAlertsOn}
                  accessibilityLabel="Text me on SMS and WhatsApp when my turn is near"
                  trackColor={{ true: colors.ink, false: colors.controlBorder }}
                />
              </View>
              <View style={styles.list}>
                {joinable.map((loc, i) => (
                  <View key={loc.id} style={[styles.row, i > 0 && styles.rowDivider]}>
                    <View style={styles.rowText}>
                      <Text style={styles.rowTitle}>{loc.name}</Text>
                      {loc.address ? <Text style={styles.rowMuted}>{loc.address}</Text> : null}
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
          ) : hasMore ? null : clinics.search ? (
            <View style={styles.emptyBox}>
              <Text style={styles.muted}>{noMatchesMessage(clinics.search)} Check the spelling, or try an area or road name.</Text>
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
              loading={loadingMore}
              onPress={() => void showMore()}
            />
          ) : null}
          {moreError ? (
            <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
              {moreError}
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
  rowText: { flex: 1, minWidth: 160, gap: 2 },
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
