import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Switch, Text, View } from "react-native";
import type { QueueEntryDto, ServiceLocationDto } from "@qm/shared";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";
import { Button, Numeral, StatusPill } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { useQueueLiveSync } from "./useQueueLiveSync";
import { LiveSyncBanner } from "./LiveSyncBanner";
import { ringProgress } from "./ringProgress";
import { TokenRing } from "./TokenRing";
import { alertNote, buildJoinRequest, DEFAULT_ALERTS_ON } from "./joinRequest";
import { dayClosedNotice } from "./dayClosed";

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
  const closedNotice = dayClosedNotice(entries);

  return (
    <View style={styles.container}>
      <LiveSyncBanner status={liveStatus} />
      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
            {error}
          </Text>
          <Button label="Try again" variant="secondary" onPress={() => void loadData()} />
        </View>
      ) : null}

      {closedNotice ? (
        <View style={styles.notice} accessibilityRole="alert">
          <Text style={styles.noticeText}>{closedNotice}</Text>
        </View>
      ) : null}

      {activeEntries.map((entry) => (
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
      ))}

      <Text style={styles.sectionTitle} accessibilityRole="header">
        {activeEntries.length === 0 ? "Join a queue" : "Other open queues"}
      </Text>
      {error || locations.length === 0 ? null : (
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
      {error ? null : locations.length === 0 ? (
        <Text style={styles.muted}>No queues are open right now. Check back later.</Text>
      ) : (
        <View style={styles.list}>
          {locations.map((loc, i) => (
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
  notice: { backgroundColor: colors.surface, borderRadius: radius.row, padding: space.l, borderLeftWidth: 4, borderLeftColor: colors.controlBorder },
  noticeText: { fontFamily: fonts.medium, fontSize: type.body, lineHeight: 22, color: colors.ink },
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
});
