import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, ActivityIndicator, Platform, StyleSheet, Switch, Text, View } from "react-native";
import type { QueueEntryDto, ServiceLocationDto } from "@qm/shared";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";
import { Button, Numeral, StatusPill } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { useQueueLiveSync } from "./useQueueLiveSync";
import { LiveSyncBanner } from "./LiveSyncBanner";
import { ringProgress } from "./ringProgress";
import { TokenRing } from "./TokenRing";
import { alertNote, buildJoinRequest, DEFAULT_ALERTS_ON } from "./joinRequest";
import { announcement, formatVisitDate, recentVisits, visitOutcome } from "./outcome";
import { statusPill } from "../ui/statusPill";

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

/** Visitor's queue (QM-53): the token ring for an active entry, then open locations as rows. */
export function QueueUserView() {
  const { user, authFetch } = useAuth();
  const signedIn = Boolean(user);
  const [locations, setLocations] = useState<ServiceLocationDto[]>([]);
  const [entries, setEntries] = useState<QueueEntryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [alertsOn, setAlertsOn] = useState(DEFAULT_ALERTS_ON);

  const loadData = useCallback(async () => {
    if (!signedIn) {
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const [locRes, myRes] = await Promise.all([
        fetch(`${API_BASE_URL}/locations?openOnly=true`),
        authFetch(`/queue/my`),
      ]);

      if (!locRes.ok || !myRes.ok) {
        setError("Couldn't load queues. Try again in a moment.");
        return;
      }
      const locData = (await locRes.json()) as { locations: ServiceLocationDto[] };
      const myData = (await myRes.json()) as { entries: QueueEntryDto[] };
      for (const e of myData.entries ?? []) {
        if (!firstSeenAhead.has(e.id)) firstSeenAhead.set(e.id, e.positionAhead);
      }
      setLocations(locData.locations ?? []);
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

  // QM-63: announce being called, and how a visit ended, when a refresh shows the change. A live
  // region that appears already filled is often not read out, so announce explicitly instead.
  // Native: announceForAccessibility. Web: react-native-web's version is a no-op, so a live region
  // that is always mounted (empty, visually hidden) gets the text instead.
  const announcedFrom = useRef<QueueEntryDto[] | null>(null);
  const [webAnnouncement, setWebAnnouncement] = useState("");
  const announceTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    if (loading) return;
    const message = announcement(announcedFrom.current ?? [], entries);
    announcedFrom.current = entries;
    if (!message) return;
    if (Platform.OS !== "web") {
      AccessibilityInfo.announceForAccessibility(message);
      return;
    }
    // Clear, then set on the next tick so a repeated message is announced again; clear afterwards
    // so a stale "It's your turn" isn't left in the page. Timers live in a ref so later refreshes
    // (which re-run this effect) don't cancel them; only a new message or unmounting does.
    announceTimers.current.forEach(clearTimeout);
    setWebAnnouncement("");
    announceTimers.current = [
      setTimeout(() => setWebAnnouncement(message), 50),
      setTimeout(() => setWebAnnouncement(""), 5_000),
    ];
  }, [entries, loading]);
  useEffect(() => () => announceTimers.current.forEach(clearTimeout), []);

  const activeLocationId = entries.find((e) => ACTIVE.includes(e.status))?.locationId ?? null;

  const liveStatus = useQueueLiveSync({
    enabled: Boolean(signedIn && activeLocationId),
    authFetch,
    locationId: activeLocationId,
    onRefresh: loadData,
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
      await loadData();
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
      await loadData();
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

  const activeEntries = entries.filter((e) => ACTIVE.includes(e.status));
  const outcome = visitOutcome(entries);
  // Joining where you already hold a ticket can only fail, so don't offer it.
  const joinable = locations.filter((loc) => !activeEntries.some((e) => e.locationId === loc.id));
  const history = recentVisits(entries, 5);

  return (
    <View style={styles.container}>
      {Platform.OS === "web" ? (
        <Text style={styles.visuallyHidden} aria-live="assertive">
          {webAnnouncement}
        </Text>
      ) : null}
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
          <Button
            label="Leave queue"
            loadingLabel="Leaving..."
            variant="secondary"
            loading={cancellingId === entry.id}
            onPress={() => void handleCancel(entry.id)}
            style={styles.leave}
          />
        </View>
        ),
      )}

      <Text style={styles.sectionTitle} accessibilityRole="header">
        {activeEntries.length === 0 ? "Join a queue" : "Other open queues"}
      </Text>
      {error || joinable.length === 0 ? null : (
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
      )}
      {error ? null : joinable.length === 0 ? (
        <Text style={styles.muted}>
          {activeEntries.length > 0 ? "No other queues are open right now." : "No queues are open right now. Check back later."}
        </Text>
      ) : (
        <View style={styles.list}>
          {joinable.map((loc, i) => (
            <View key={loc.id} style={[styles.row, i > 0 && styles.rowDivider]}>
              <View style={styles.rowText}>
                <Text style={styles.rowTitle}>{loc.name}</Text>
                {loc.address ? <Text style={styles.rowMuted}>{loc.address}</Text> : null}
              </View>
              <Button
                label="Join queue"
                loadingLabel="Joining..."
                loading={joiningId === loc.id}
                onPress={() => void handleJoin(loc.id)}
              />
            </View>
          ))}
        </View>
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
  // Present for screen readers, invisible on screen (web live region, QM-63).
  visuallyHidden: { position: "absolute", width: 1, height: 1, margin: -1, overflow: "hidden" },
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
