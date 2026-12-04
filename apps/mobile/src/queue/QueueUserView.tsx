import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { QueueEntryDto, ServiceLocationDto } from "@qm/shared";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";
import { useQueueLiveSync } from "./useQueueLiveSync";
import { LiveSyncBanner } from "./LiveSyncBanner";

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

export function QueueUserView() {
  const { tokens } = useAuth();
  const [locations, setLocations] = useState<ServiceLocationDto[]>([]);
  const [entries, setEntries] = useState<QueueEntryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!tokens?.accessToken) {
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const [locRes, myRes] = await Promise.all([
        fetch(`${API_BASE_URL}/locations?openOnly=true`),
        fetch(`${API_BASE_URL}/queue/my`, {
          headers: { Authorization: `Bearer ${tokens.accessToken}` },
        }),
      ]);

      if (!locRes.ok || !myRes.ok) {
        setError("Unable to load queues. Pull or tap refresh.");
        return;
      }
      const locData = (await locRes.json()) as { locations: ServiceLocationDto[] };
      const myData = (await myRes.json()) as { entries: QueueEntryDto[] };
      setLocations(locData.locations ?? []);
      setEntries(myData.entries ?? []);
    } catch {
      setError("Network error while loading queues.");
    } finally {
      setLoading(false);
    }
  }, [tokens?.accessToken]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeLocationId =
    entries.find((e) =>
      ["WAITING", "NOTIFIED", "IN_PROGRESS"].includes(e.status),
    )?.locationId ?? null;

  const liveStatus = useQueueLiveSync({
    enabled: Boolean(tokens?.accessToken && activeLocationId),
    accessToken: tokens?.accessToken,
    locationId: activeLocationId,
    onRefresh: loadData,
  });

  async function handleJoin(locationId: string) {
    if (!tokens?.accessToken) return;
    setError(null);
    setJoiningId(locationId);
    try {
      const res = await fetch(`${API_BASE_URL}/queue/join`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokens.accessToken}`,
        },
        body: JSON.stringify({
          locationId,
          smsConsent: true,
          idempotencyKey: createIdempotencyKey(locationId),
        }),
      });
      if (!res.ok) {
        const msg = await readApiErrorMessage(
          res,
          "Could not join queue. You may already have an active token.",
        );
        setError(msg);
        return;
      }
      await loadData();
    } catch {
      setError("Network error while joining queue.");
    } finally {
      setJoiningId(null);
    }
  }

  async function handleCancel(entryId: string) {
    if (!tokens?.accessToken) return;
    setError(null);
    setCancellingId(entryId);
    try {
      const res = await fetch(`${API_BASE_URL}/queue/${entryId}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      });
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, "Could not cancel queue entry.");
        setError(msg);
        return;
      }
      await loadData();
    } catch {
      setError("Network error while cancelling.");
    } finally {
      setCancellingId(null);
    }
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" />
        <Text style={styles.muted}>Loading queues...</Text>
      </View>
    );
  }

  const activeEntries = entries.filter((e) =>
    ["WAITING", "NOTIFIED", "IN_PROGRESS"].includes(e.status),
  );

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <LiveSyncBanner status={liveStatus} />
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}

      <Text style={styles.sectionTitle} accessibilityRole="header">
        Your Active Queue
      </Text>
      {Platform.OS === "web" ? (
        <Text style={styles.muted}>
          On the web, turn alerts arrive by SMS or WhatsApp (no push notifications).
        </Text>
      ) : null}
      {activeEntries.length === 0 ? (
        <Text style={styles.muted}>No active appointments. Join a location below.</Text>
      ) : (
        activeEntries.map((entry) => (
          <View key={entry.id} style={styles.card}>
            <Text style={styles.cardTitle}>
              {entry.locationName ?? entry.locationId} — Token #{entry.tokenNumber}
            </Text>
            <Text style={styles.position} accessibilityLiveRegion="polite">
              People ahead: {entry.positionAhead} ({entry.status})
            </Text>
            <Pressable
              style={styles.cancelBtn}
              onPress={() => void handleCancel(entry.id)}
              disabled={cancellingId === entry.id}
              accessibilityRole="button"
            >
              <Text style={styles.cancelBtnText}>
                {cancellingId === entry.id ? "Cancelling..." : "Cancel"}
              </Text>
            </Pressable>
          </View>
        ))
      )}

      <Text style={styles.sectionTitle} accessibilityRole="header">
        Open Service Locations
      </Text>
      {locations.length === 0 ? (
        <Text style={styles.muted}>No open queues right now.</Text>
      ) : (
        locations.map((loc) => (
          <View key={loc.id} style={styles.card}>
            <Text style={styles.cardTitle}>{loc.name}</Text>
            {loc.address ? <Text style={styles.muted}>{loc.address}</Text> : null}
            <Pressable
              style={styles.joinBtn}
              onPress={() => void handleJoin(loc.id)}
              disabled={joiningId === loc.id}
              accessibilityRole="button"
            >
              <Text style={styles.joinBtnText}>
                {joiningId === loc.id ? "Joining..." : "Join Queue"}
              </Text>
            </Pressable>
          </View>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, width: "100%" },
  center: { padding: 24, alignItems: "center" },
  sectionTitle: {
    fontSize: 18,
    fontWeight: "700",
    marginTop: 12,
    marginBottom: 8,
    color: "#0f172a",
  },
  card: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 10,
    padding: 14,
    marginBottom: 10,
    backgroundColor: "#f8fafc",
  },
  cardTitle: { fontSize: 16, fontWeight: "600", color: "#0f172a" },
  position: { fontSize: 14, color: "#0f172a", marginTop: 4, fontWeight: "500" },
  muted: { fontSize: 14, color: "#64748b", marginTop: 2 },
  error: { color: "#dc2626", marginBottom: 10 },
  joinBtn: {
    minHeight: 44,
    marginTop: 10,
    backgroundColor: "#0f172a",
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  joinBtnText: { color: "#fff", fontWeight: "600" },
  cancelBtn: {
    minHeight: 44,
    marginTop: 10,
    borderWidth: 1,
    borderColor: "#dc2626",
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelBtnText: { color: "#dc2626", fontWeight: "600" },
});
