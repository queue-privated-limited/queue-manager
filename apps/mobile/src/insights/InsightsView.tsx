import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type {
  InsightsRange,
  InsightsSummaryDto,
  ServiceLocationDto,
} from "@qm/shared";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";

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
        <ActivityIndicator size="large" />
        <Text style={styles.muted}>Loading insights...</Text>
      </View>
    );
  }

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />
      }
    >
      <View style={styles.chipRow}>
        {(["7d", "30d"] as const).map((r) => (
          <Pressable
            key={r}
            style={[styles.chip, range === r && styles.chipActive]}
            onPress={() => setRange(r)}
            accessibilityRole="button"
            accessibilityState={{ selected: range === r }}
          >
            <Text style={[styles.chipText, range === r && styles.chipTextActive]}>
              Last {r === "7d" ? "7 Days" : "30 Days"}
            </Text>
          </Pressable>
        ))}
      </View>

      {locations.length > 1 ? (
        <View style={styles.chipRow}>
          <Pressable
            style={[styles.chip, selectedLocationId === null && styles.chipActive]}
            onPress={() => setSelectedLocationId(null)}
            accessibilityRole="button"
            accessibilityState={{ selected: selectedLocationId === null }}
          >
            <Text
              style={[
                styles.chipText,
                selectedLocationId === null && styles.chipTextActive,
              ]}
            >
              All Locations
            </Text>
          </Pressable>
          {locations.map((loc) => (
            <Pressable
              key={loc.id}
              style={[styles.chip, selectedLocationId === loc.id && styles.chipActive]}
              onPress={() => setSelectedLocationId(loc.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: selectedLocationId === loc.id }}
            >
              <Text
                style={[
                  styles.chipText,
                  selectedLocationId === loc.id && styles.chipTextActive,
                ]}
              >
                {loc.name}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {error ? (
        <View style={styles.center}>
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {error}
          </Text>
          <Pressable
            style={styles.retryBtn}
            onPress={() => void loadInsights()}
            accessibilityRole="button"
          >
            <Text style={styles.retryBtnText}>Retry</Text>
          </Pressable>
        </View>
      ) : !insights || insights.totalEntries === 0 ? (
        <View style={styles.card}>
          <Text style={styles.muted}>No queue activity recorded in this period.</Text>
        </View>
      ) : (
        <View style={styles.grid}>
          <View style={styles.card}>
            <Text style={styles.kpiLabel}>Total Served</Text>
            <Text style={styles.kpiValue}>
              {insights.totalServed} / {insights.totalEntries}
            </Text>
          </View>
          <View style={styles.card}>
            <Text style={styles.kpiLabel}>Avg Wait Time</Text>
            <Text style={styles.kpiValue}>
              {insights.avgWaitMinutes !== null ? `${insights.avgWaitMinutes} min` : "—"}
            </Text>
          </View>
          <View style={styles.card}>
            <Text style={styles.kpiLabel}>Online vs Walk-In</Text>
            <Text style={styles.kpiValue}>
              {insights.onlineCount} online • {insights.walkInCount} walk-in
            </Text>
          </View>
          <View style={styles.card}>
            <Text style={styles.kpiLabel}>No-Show Rate</Text>
            <Text style={styles.kpiValue}>
              {(insights.noShowRate * 100).toFixed(1)}% ({insights.noShowCount})
            </Text>
          </View>
          <View style={styles.card}>
            <Text style={styles.kpiLabel}>Cancelled</Text>
            <Text style={styles.kpiValue}>{insights.cancelledCount}</Text>
          </View>
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12, paddingVertical: 8 },
  center: { alignItems: "center", justifyContent: "center", padding: 24, gap: 12 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#ffffff",
  },
  chipActive: { backgroundColor: "#0f172a", borderColor: "#0f172a" },
  chipText: { fontSize: 13, fontWeight: "600", color: "#334155" },
  chipTextActive: { color: "#ffffff" },
  grid: { gap: 10 },
  card: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 10,
    padding: 12,
    backgroundColor: "#f8fafc",
    gap: 4,
  },
  kpiLabel: { fontSize: 12, fontWeight: "600", color: "#475569" },
  kpiValue: { fontSize: 18, fontWeight: "700", color: "#0f172a" },
  retryBtn: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#0f172a",
  },
  retryBtnText: { color: "#0f172a", fontWeight: "600", fontSize: 13 },
  muted: { fontSize: 13, color: "#475569" },
  error: { color: "#dc2626", fontSize: 13, fontWeight: "500" },
});
