import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import type { Gender, QueueEntryDto, ServiceLocationDto } from "@qm/shared";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";

const GENDERS: Gender[] = ["MALE", "FEMALE", "OTHER"];

async function readApiErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    return body?.error?.message || fallback;
  } catch {
    return fallback;
  }
}

export function OperatorQueueView() {
  const { tokens } = useAuth();
  const [locations, setLocations] = useState<ServiceLocationDto[]>([]);
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(null);
  const [entries, setEntries] = useState<QueueEntryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [patientName, setPatientName] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [ageText, setAgeText] = useState("");
  const [gender, setGender] = useState<Gender | null>(null);
  const [smsConsent, setSmsConsent] = useState(false);

  const loadLocations = useCallback(async () => {
    if (!tokens?.accessToken) {
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const locRes = await fetch(`${API_BASE_URL}/queue/locations`, {
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      });
      if (!locRes.ok) {
        setError(await readApiErrorMessage(locRes, "Unable to load assigned locations."));
        return;
      }
      const locData = (await locRes.json()) as { locations: ServiceLocationDto[] };
      const list = locData.locations ?? [];
      setLocations(list);
      setSelectedLocationId((prev) =>
        prev && list.some((l) => l.id === prev) ? prev : (list[0]?.id ?? null),
      );
    } catch {
      setError("Network error while loading assigned locations.");
    } finally {
      setLoading(false);
    }
  }, [tokens?.accessToken]);

  const loadLiveQueue = useCallback(
    async (locationId: string) => {
      if (!tokens?.accessToken) return;
      setError(null);
      try {
        const liveRes = await fetch(
          `${API_BASE_URL}/queue/live?locationId=${encodeURIComponent(locationId)}`,
          { headers: { Authorization: `Bearer ${tokens.accessToken}` } },
        );
        if (!liveRes.ok) {
          setError(await readApiErrorMessage(liveRes, "Unable to load live queue."));
          return;
        }
        const liveData = (await liveRes.json()) as { entries: QueueEntryDto[] };
        setEntries(liveData.entries ?? []);
      } catch {
        setError("Network error while loading live queue.");
      }
    },
    [tokens?.accessToken],
  );

  useEffect(() => {
    void loadLocations();
  }, [loadLocations]);

  useEffect(() => {
    if (selectedLocationId) {
      void loadLiveQueue(selectedLocationId);
    } else {
      setEntries([]);
    }
  }, [selectedLocationId, loadLiveQueue]);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      if (selectedLocationId) {
        await loadLiveQueue(selectedLocationId);
      } else {
        await loadLocations();
      }
    } finally {
      setRefreshing(false);
    }
  }

  async function handleWalkInSubmit() {
    if (!tokens?.accessToken || !selectedLocationId) return;
    if (!patientName.trim() || !phoneNumber.trim()) {
      setError("Patient name and phone number are required.");
      return;
    }

    const parsedAge = ageText.trim() ? Number.parseInt(ageText.trim(), 10) : undefined;
    if (
      ageText.trim() &&
      (parsedAge === undefined || Number.isNaN(parsedAge) || parsedAge < 0 || parsedAge > 130)
    ) {
      setError("Enter a valid age between 0 and 130.");
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE_URL}/queue/walk-in`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokens.accessToken}`,
        },
        body: JSON.stringify({
          locationId: selectedLocationId,
          patientName: patientName.trim(),
          phoneNumber: phoneNumber.trim(),
          gender: gender ?? undefined,
          age: parsedAge,
          smsConsent,
        }),
      });
      if (!res.ok) {
        setError(await readApiErrorMessage(res, "Could not add walk-in patient."));
        return;
      }
      setPatientName("");
      setPhoneNumber("");
      setAgeText("");
      setGender(null);
      setSmsConsent(false);
      await loadLiveQueue(selectedLocationId);
    } catch {
      setError("Network error while adding walk-in.");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" />
        <Text style={styles.muted}>Loading operator queue...</Text>
      </View>
    );
  }

  if (locations.length === 0) {
    return (
      <View style={styles.center}>
        {error ? (
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : (
          <Text style={styles.muted}>No service locations assigned to your account.</Text>
        )}
        <Pressable
          style={styles.retryBtn}
          onPress={() => void loadLocations()}
          accessibilityRole="button"
        >
          <Text style={styles.retryBtnText}>Retry</Text>
        </Pressable>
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
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}

      {locations.length > 1 ? (
        <View style={styles.locationRow}>
          {locations.map((loc) => (
            <Pressable
              key={loc.id}
              style={[
                styles.chip,
                selectedLocationId === loc.id && styles.chipActive,
              ]}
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

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Fast Walk-In Intake</Text>
        <TextInput
          style={styles.input}
          placeholder="Patient Name"
          value={patientName}
          onChangeText={setPatientName}
          accessibilityLabel="Patient Name"
        />
        <TextInput
          style={styles.input}
          placeholder="Phone Number (e.g. +919876543210)"
          value={phoneNumber}
          onChangeText={setPhoneNumber}
          keyboardType="phone-pad"
          accessibilityLabel="Phone Number"
        />
        <TextInput
          style={styles.input}
          placeholder="Age (optional)"
          value={ageText}
          onChangeText={setAgeText}
          keyboardType="number-pad"
          accessibilityLabel="Age"
        />
        <View style={styles.genderRow}>
          {GENDERS.map((g) => (
            <Pressable
              key={g}
              style={[styles.chip, gender === g && styles.chipActive]}
              onPress={() => setGender(gender === g ? null : g)}
              accessibilityRole="button"
              accessibilityState={{ selected: gender === g }}
            >
              <Text style={[styles.chipText, gender === g && styles.chipTextActive]}>
                {g}
              </Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.switchRow}>
          <Text style={styles.muted}>SMS notification consent</Text>
          <Switch
            value={smsConsent}
            onValueChange={setSmsConsent}
            accessibilityLabel="SMS notification consent"
          />
        </View>
        <Pressable
          style={[styles.primaryBtn, submitting && styles.primaryBtnDisabled]}
          onPress={() => void handleWalkInSubmit()}
          disabled={submitting}
          accessibilityRole="button"
          accessibilityState={{ disabled: submitting }}
        >
          <Text style={styles.primaryBtnText}>
            {submitting ? "Adding..." : "Issue Walk-In Token"}
          </Text>
        </Pressable>
      </View>

      <View style={styles.liveHeader}>
        <Text style={styles.sectionTitle}>Live Queue ({entries.length})</Text>
        <Pressable
          style={styles.retryBtn}
          onPress={() => void handleRefresh()}
          accessibilityRole="button"
        >
          <Text style={styles.retryBtnText}>Refresh</Text>
        </Pressable>
      </View>

      {entries.length === 0 ? (
        <Text style={styles.muted}>No active tokens in queue.</Text>
      ) : (
        entries.map((entry) => (
          <View key={entry.id} style={styles.card}>
            <Text style={styles.cardTitle}>
              #{entry.tokenNumber} — {entry.patientName}
            </Text>
            <Text style={styles.muted}>
              {entry.entryType} • {entry.status}
              {entry.gender ? ` • ${entry.gender}` : ""}
              {entry.age !== null && entry.age !== undefined ? ` • ${entry.age}y` : ""}
            </Text>
          </View>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12, paddingVertical: 8 },
  center: { alignItems: "center", justifyContent: "center", padding: 24, gap: 12 },
  sectionTitle: { fontSize: 16, fontWeight: "700", color: "#0f172a", marginBottom: 4 },
  liveHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  locationRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  genderRow: { flexDirection: "row", gap: 8, marginBottom: 8 },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  card: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 10,
    padding: 12,
    backgroundColor: "#f8fafc",
    gap: 6,
  },
  cardTitle: { fontSize: 15, fontWeight: "600", color: "#0f172a" },
  input: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 10,
    minHeight: 44,
    backgroundColor: "#ffffff",
  },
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
  primaryBtn: {
    backgroundColor: "#0f172a",
    minHeight: 44,
    justifyContent: "center",
    borderRadius: 8,
    alignItems: "center",
  },
  primaryBtnDisabled: { opacity: 0.6 },
  primaryBtnText: { color: "#ffffff", fontWeight: "600" },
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
