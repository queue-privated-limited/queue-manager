import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type {
  InsightsRange,
  InsightsSummaryDto,
  ServiceLocationDto,
} from "@qm/shared";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";
import { Button, Numeral } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { entryMix } from "./entryMix";

async function readApiErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    return body?.error?.message || fallback;
  } catch {
    return fallback;
  }
}

export function InsightsView() {
  const { tokens } = useAuth();
  const [range, setRange] = useState<InsightsRange>("7d");
  const [locations, setLocations] = useState<ServiceLocationDto[]>([]);
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(null);
  const [insights, setInsights] = useState<InsightsSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadLocations = useCallback(async () => {
    if (!tokens?.accessToken) return;
    try {
      const res = await fetch(`${API_BASE_URL}/queue/locations`, {
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { locations: ServiceLocationDto[] };
        setLocations(data.locations ?? []);
      }
    } catch {
      // Non-fatal: insights can still load for all locations
    }
  }, [tokens?.accessToken]);

  const loadInsights = useCallback(async () => {
    if (!tokens?.accessToken) {
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const params = new URLSearchParams({ range });
      if (selectedLocationId) {
        params.set("locationId", selectedLocationId);
      }
      const res = await fetch(`${API_BASE_URL}/insights?${params.toString()}`, {
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      });
      if (!res.ok) {
        setError(await readApiErrorMessage(res, "Unable to load insights."));
        return;
      }
      const data = (await res.json()) as { insights: InsightsSummaryDto };
      setInsights(data.insights);
    } catch {
      setError("Network error while loading insights.");
    } finally {
      setLoading(false);
    }
  }, [tokens?.accessToken, range, selectedLocationId]);

  useEffect(() => {
    void loadLocations();
  }, [loadLocations]);

  useEffect(() => {
    void loadInsights();
  }, [loadInsights]);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await loadInsights();
    } finally {
      setRefreshing(false);
    }
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.ink} />
        <Text style={styles.muted}>Loading insights...</Text>
      </View>
    );
  }

  const ranges: Array<{ value: InsightsRange; label: string }> = [
    { value: "7d", label: "Last 7 days" },
    { value: "30d", label: "Last 30 days" },
  ];
  const locationOptions: Array<{ id: string | null; label: string }> = [
    { id: null, label: "All locations" },
    ...locations.map((loc) => ({ id: loc.id, label: loc.name })),
  ];

  return (
    <View style={styles.container}>
      <View style={styles.filters}>
        <View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel="Period">
          {ranges.map((r) => (
            <Choice key={r.value} label={r.label} selected={range === r.value} onPress={() => setRange(r.value)} />
          ))}
        </View>
        <Button
          label="Refresh"
          loadingLabel="Refreshing..."
          variant="secondary"
          loading={refreshing}
          onPress={() => void handleRefresh()}
        />
      </View>

      {locations.length > 1 ? (
        <View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel="Location">
          {locationOptions.map((opt) => (
            <Choice
              key={opt.id ?? "all"}
              label={opt.label}
              selected={selectedLocationId === opt.id}
              onPress={() => setSelectedLocationId(opt.id)}
            />
          ))}
        </View>
      ) : null}

      {error ? (
        <View style={styles.center}>
          <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
            {error}
          </Text>
          <Button label="Try again" variant="secondary" onPress={() => void loadInsights()} />
        </View>
      ) : !insights || insights.totalEntries === 0 ? (
        <Text style={styles.muted}>No queue activity in this period yet.</Text>
      ) : (
        <>
          <View style={styles.band}>
            <Stat value={insights.totalServed} label={`served of ${insights.totalEntries}`} />
            <Stat
              value={insights.avgWaitMinutes !== null ? insights.avgWaitMinutes : "–"}
              label="min average wait"
            />
            <Stat value={`${(insights.noShowRate * 100).toFixed(1)}%`} label={`no-shows (${insights.noShowCount})`} />
            <Stat value={insights.cancelledCount} label="left the queue" />
          </View>

          <View style={styles.mix}>
            <Text style={styles.sectionTitle} accessibilityRole="header">
              Online vs walk-in
            </Text>
            <MixBar online={insights.onlineCount} walkIn={insights.walkInCount} />
          </View>
        </>
      )}
    </View>
  );
}

function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      style={[styles.choice, selected && styles.choiceSelected]}
      onPress={onPress}
      accessibilityRole="radio"
      aria-checked={selected}
    >
      <Text style={[styles.choiceLabel, selected && styles.choiceLabelSelected]}>{label}</Text>
    </Pressable>
  );
}

function Stat({ value, label }: { value: number | string; label: string }) {
  return (
    <View style={styles.stat} accessible accessibilityLabel={`${value} ${label}`}>
      <Numeral size={type.display.s}>{value}</Numeral>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function MixBar({ online, walkIn }: { online: number; walkIn: number }) {
  const mix = entryMix(online, walkIn);
  return (
    <View accessible accessibilityLabel={`${online} online, ${walkIn} walk-in`} style={styles.mixBody}>
      <View style={styles.bar}>
        {mix.online > 0 ? <View style={[styles.barOnline, { flex: mix.online }]} /> : null}
        {mix.walkIn > 0 ? <View style={[styles.barWalkIn, { flex: mix.walkIn }]} /> : null}
      </View>
      <View style={styles.legend}>
        <Text style={styles.legendText}>
          <Text style={styles.legendStrong}>{online}</Text> online
        </Text>
        <Text style={styles.legendText}>
          <Text style={styles.legendStrong}>{walkIn}</Text> walk-in
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { width: "100%", gap: space.l },
  center: { alignItems: "center", gap: space.m, paddingVertical: space.xl },
  filters: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: space.m },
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
  band: {
    flexDirection: "row",
    flexWrap: "wrap",
    backgroundColor: colors.surface,
    borderRadius: radius.panel,
    paddingVertical: space.l,
  },
  stat: { flexGrow: 1, flexBasis: 140, paddingHorizontal: space.xl, paddingVertical: space.s, gap: 2 },
  statLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.muted },
  mix: { gap: space.m },
  sectionTitle: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink },
  mixBody: { gap: space.s },
  bar: { flexDirection: "row", height: 16, borderRadius: radius.pill, overflow: "hidden", backgroundColor: colors.neutralWash },
  barOnline: { backgroundColor: colors.ink },
  barWalkIn: { backgroundColor: colors.controlBorder },
  legend: { flexDirection: "row", justifyContent: "space-between" },
  legendText: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  legendStrong: { fontFamily: fonts.semibold, color: colors.ink },
  muted: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted, textAlign: "center" },
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose, textAlign: "center" },
});
