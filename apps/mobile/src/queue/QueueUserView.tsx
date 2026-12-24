import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from "react";
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from "react-native";
import { LOCATION_SEARCH_MAX_LENGTH } from "@qm/shared";
import { refusalMessage } from "../api/qmApi";
import { publicApi } from "../api/useApi";
import { useAuth } from "../auth/AuthContext";
import { Button, FocusGroup, Numeral, StatusPill, SwitchRow, TextField, useRevealInScreen } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { LiveSyncBanner } from "./LiveSyncBanner";
import { ringProgress } from "./ringProgress";
import { TokenRing } from "./TokenRing";
import { joinAlertsNote, ticketAlertsNote } from "./alertCopy";
import { alertNote } from "./joinRequest";
import { useAnnouncer } from "../ui/useAnnouncer";
import { formatVisitDate, recentVisits, visitOutcome } from "./outcome";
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
import { BrowserAlertsControl } from "./BrowserAlertsControl";
import {
  aheadCountLabel,
  aheadOfYouText,
  joinAlertsLabel,
  leaveQueueLabel,
  stayInQueueLabel,
  ticketAlertsLabel,
} from "./ticketLabels";
import { activeTickets, firstSeenAheadOf, visitorLoadErrorShown } from "./visitorController";
import { useVisitorController } from "./useVisitorController";

const CLINIC_LOAD_FAILED = {
  first: "Couldn't load clinics. Try again in a moment.",
  more: "Couldn't load more clinics. Try again.",
  refresh: "Couldn't refresh clinics.",
} as const;

/** One page of open clinics through the app's API client (timeouts, retries, wake banner). */
const fetchClinicPage: FetchClinicPage = async ({ search, cursor, limit, purpose }) => {
  try {
    const res = await publicApi.locations.list(clinicListPath({ search, cursor, limit }));
    if (!res.ok) return { ok: false, message: refusalMessage(res, CLINIC_LOAD_FAILED[purpose]) };
    return { ok: true, page: readClinicPage(res.data, search) };
  } catch {
    return { ok: false, message: "No connection. Check your internet and try again." };
  }
};

/**
 * Visitor's queue (QM-53): the token ring for an active entry, then open clinics as rows, with
 * search and "Show more" (QM-86). The tickets, joining and leaving live in the visitor controller
 * (QM-191, visitorController); this screen renders its state. `onOpenProfile` switches to the
 * Profile tab, offered when a join with alerts (QM-214) or a ticket's alerts switch (QM-223) needs
 * the phone verified.
 */
export function QueueUserView({ onOpenProfile }: { onOpenProfile?: () => void } = {}) {
  const { user } = useAuth();
  const signedIn = Boolean(user);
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

  // QM-63: being called, and how a visit ended, are read out when a load shows the change.
  const { announce, region: announcer } = useAnnouncer("assertive");
  const { visitor, state, liveStatus, alertState, askForAlerts } = useVisitorController({
    announce,
    clinics: clinicRefresher,
  });
  const {
    loading,
    entries,
    error,
    joiningId,
    cancellingId,
    confirmLeaveId,
    leaveError,
    joinError,
    alertsOn,
    smsAlerts,
    alertChannel,
    ticketAlerts,
    ticketAlertsError,
  } = state;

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

  // First page of open clinics for the search. A newer search drops this one's answer.
  useEffect(() => {
    if (signedIn) void clinicStore.load(search);
  }, [signedIn, search, clinicStore]);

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

  const activeEntries = activeTickets(entries);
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
      <LiveSyncBanner status={liveStatus} loadErrorShown={visitorLoadErrorShown(state)} />
      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
            {error.message}
          </Text>
          {error.toProfile && onOpenProfile ? (
            // QM-214: a join with alerts needs a verified phone, verified on the Profile tab.
            <Button label="Go to Profile" variant="secondary" onPress={onOpenProfile} />
          ) : (
            <Button
              label="Try again"
              variant="secondary"
              onPress={() => void visitor.retry()}
            />
          )}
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
            <FocusGroup
              style={styles.yourTurnBody}
              accessibilityLabel={`It's your turn. Token ${entry.tokenNumber}. Go to the counter now.`}
            >
              <Text style={styles.yourTurnTitle}>It's your turn</Text>
              <Numeral size={type.display.l}>{entry.tokenNumber}</Numeral>
              <Text style={styles.yourTurnLead}>Go to the counter now.</Text>
            </FocusGroup>
          </View>
        ) : (
        // QM-201: collapsable={false} keeps the card one native view holding its content. A View that
        // only paints is mounted beside its children, and Android's Tab order then read the whole card
        // as one row, left to right: Leave queue, at the left edge, came before the ring and was skipped.
        <View key={entry.id} style={styles.ticket} collapsable={false}>
          <Text style={styles.place} accessibilityRole="header">
            {entry.locationName ?? "Your queue"}
          </Text>
          <TokenRing
            tokenNumber={entry.tokenNumber}
            aheadNow={entry.positionAhead}
            progress={ringProgress({
              firstSeenAhead: firstSeenAheadOf(entry),
              aheadNow: entry.positionAhead,
              status: entry.status,
            })}
          />
          {/* Live region on the visible count, so position changes are announced on web too. One item for
              screen readers, "3 people ahead of you", not the bare "3" then the words; the ring above
              leaves the count out, so it is read once (QM-141). Atomic, so on web a change is announced as
              "2 people ahead of you", not just the changed "2". */}
          <FocusGroup
            style={styles.aheadRow}
            accessibilityLabel={aheadCountLabel(entry.positionAhead)}
            accessibilityLiveRegion="polite"
            aria-live="polite"
            accessibilityAtomic
          >
            <Numeral size={type.display.s}>{entry.positionAhead}</Numeral>
            <Text style={styles.aheadLabel}>{aheadOfYouText(entry.positionAhead)}</Text>
          </FocusGroup>
          <StatusPill status={entry.status} style={styles.centered} />
          <Text style={styles.muted}>{alertNote(entry.smsConsent, alertChannel)}</Text>
          {/* QM-75: consent can be withdrawn, and given again, on the ticket itself. Shown while the API can
              send SMS (QM-212), and always while the ticket holds consent (one stored before QM-212, say), so
              it can always be turned off. While a change is on its way the switch shows the value asked for. */}
          {smsAlerts || entry.smsConsent === true ? (
            <SwitchRow
              style={[styles.switchRow, styles.ticketSwitchRow]}
              value={ticketAlerts?.entryId === entry.id ? ticketAlerts.smsConsent : entry.smsConsent === true}
              onValueChange={(on) => void visitor.setTicketAlerts(entry.id, on)}
              // One change at a time: another ticket's switch waits for it rather than ignoring a tap.
              disabled={ticketAlerts !== null && ticketAlerts.entryId !== entry.id}
              accessibilityLabel={ticketAlertsLabel(entry, alertChannel)}
              accessibilityHint={ticketAlertsNote(alertChannel)}
              trackColor={{ true: colors.ink, false: colors.controlBorder }}
            >
              <View style={styles.switchText}>
                <Text style={styles.rowTitle}>Text me when my turn is near</Text>
                <Text style={styles.rowMuted}>{ticketAlertsNote(alertChannel)}</Text>
              </View>
            </SwitchRow>
          ) : null}
          {ticketAlertsError?.entryId === entry.id ? (
            <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
              {ticketAlertsError.message}
            </Text>
          ) : null}
          {ticketAlertsError?.entryId === entry.id && ticketAlertsError.toProfile && onOpenProfile ? (
            // QM-223: turning alerts on needs a verified phone, verified on the Profile tab, as at join.
            <Button label="Go to Profile" variant="secondary" onPress={onOpenProfile} />
          ) : null}
          <BrowserAlertsControl state={alertState} onAllow={askForAlerts} />
          {confirmLeaveId === entry.id ? (
            // QM-97: on a phone this opened below the fold, hiding "Stay in the queue". It scrolls into
            // view when it opens and when a failure is added (see revealLeaveConfirm).
            <View style={styles.confirmBox} ref={confirmLeaveRef} onLayout={revealLeaveConfirm} collapsable={false}>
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
                onPress={() => void visitor.leave(entry.id)}
                style={styles.leave}
              />
              <Button
                label="Stay in the queue"
                accessibilityLabel={stayInQueueLabel(entry)}
                variant="secondary"
                onPress={visitor.stay}
                style={styles.leave}
              />
            </View>
          ) : (
            <Button
              label="Leave queue"
              accessibilityLabel={leaveQueueLabel(entry)}
              variant="secondary"
              onPress={() => visitor.askLeave(entry.id)}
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
              {/* QM-212: consent is asked for only when the API can send SMS alerts. */}
              {smsAlerts ? (
                <SwitchRow
                  style={styles.switchRow}
                  value={alertsOn}
                  onValueChange={visitor.setAlertsOn}
                  accessibilityLabel={joinAlertsLabel(joinable.map((loc) => loc.name), hasMore, alertChannel)}
                  accessibilityHint={joinAlertsNote(alertChannel)}
                  trackColor={{ true: colors.ink, false: colors.controlBorder }}
                >
                  <View style={styles.switchText}>
                    <Text style={styles.rowTitle}>Text me when my turn is near</Text>
                    <Text style={styles.rowMuted}>{joinAlertsNote(alertChannel)}</Text>
                  </View>
                </SwitchRow>
              ) : null}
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
                      onPress={() => void visitor.join(loc.id)}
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
              <FocusGroup
                key={v.id}
                style={[styles.row, i > 0 && styles.rowDivider]}
                accessibilityLabel={`${formatVisitDate(v.queueDate)}, ${v.locationName ?? "Queue"}, token ${v.tokenNumber}, ${statusPill(v.status).label}`}
              >
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle}>{v.locationName ?? "Queue"}</Text>
                  <Text style={styles.rowMuted}>
                    {formatVisitDate(v.queueDate)}, token {v.tokenNumber}
                  </Text>
                </View>
                <StatusPill status={v.status} />
              </FocusGroup>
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
  // Inside the ticket card: full width, on the paper tone so the row reads as one control (QM-75).
  ticketSwitchRow: { alignSelf: "stretch", backgroundColor: colors.paper },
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
