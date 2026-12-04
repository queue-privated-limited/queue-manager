import { useCallback, useEffect, useRef, useState } from "react";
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
import { PhoneSchema, type Gender, type QueueEntryDto, type ServiceLocationDto } from "@qm/shared";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";
import { useQueueLiveSync } from "./useQueueLiveSync";
import { LiveSyncBanner } from "./LiveSyncBanner";
import { createLatestRequestGuard } from "./latestRequest";
import { liveQueueState } from "./liveQueueState";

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
  // Live-queue load state, separate from form errors, so "empty" is shown only after a load (QM-32).
  const [queueLoaded, setQueueLoaded] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  // Only the newest live-queue request may update state (polls, refreshes and location
  // switches overlap); older responses are dropped.
  const queueRequests = useRef(createLatestRequestGuard()).current;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [callingNext, setCallingNext] = useState(false);
  const [updatingEntryId, setUpdatingEntryId] = useState<string | null>(null);
  const [notesByEntryId, setNotesByEntryId] = useState<Record<string, string>>({});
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
      const request = queueRequests.start();
      // queueError is cleared only on success, so a persistent failure doesn't flash a
      // spinner or re-announce the alert on every poll.
      try {
        const liveRes = await fetch(
          `${API_BASE_URL}/queue/live?locationId=${encodeURIComponent(locationId)}`,
          { headers: { Authorization: `Bearer ${tokens.accessToken}` } },
        );
        if (!liveRes.ok) {
          const message = await readApiErrorMessage(liveRes, "Unable to load live queue.");
          if (queueRequests.isCurrent(request)) setQueueError(message);
          return;
        }
        const liveData = (await liveRes.json()) as { entries: QueueEntryDto[] };
        if (!queueRequests.isCurrent(request)) return;
        setEntries(liveData.entries ?? []);
        setQueueLoaded(true);
        setQueueError(null);
      } catch {
        if (queueRequests.isCurrent(request)) setQueueError("Network error while loading live queue.");
      }
    },
    [tokens?.accessToken, queueRequests],
  );

  useEffect(() => {
    void loadLocations();
  }, [loadLocations]);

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

  const refreshSelectedQueue = useCallback(() => {
    if (selectedLocationId) {
      return loadLiveQueue(selectedLocationId);
    }
  }, [selectedLocationId, loadLiveQueue]);

  const liveStatus = useQueueLiveSync({
    enabled: Boolean(tokens?.accessToken && selectedLocationId),
    accessToken: tokens?.accessToken,
    locationId: selectedLocationId,
    onRefresh: refreshSelectedQueue,
  });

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

    // Same E.164 rule as the API (QM-33), so operators see the clear message, not a 400.
    const phone = PhoneSchema.safeParse(phoneNumber);
    if (!phone.success) {
      setError(phone.error.issues[0]?.message ?? "Enter a valid phone number.");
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
          phoneNumber: phone.data,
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

  async function handleCallNext() {
    if (!tokens?.accessToken || !selectedLocationId) return;
    setError(null);
    setCallingNext(true);
    try {
      const res = await fetch(`${API_BASE_URL}/queue/call-next`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokens.accessToken}`,
        },
        body: JSON.stringify({ locationId: selectedLocationId }),
      });
      if (!res.ok) {
        setError(await readApiErrorMessage(res, "Could not call next token."));
        return;
      }
      await loadLiveQueue(selectedLocationId);
    } catch {
      setError("Network error while calling next token.");
    } finally {
      setCallingNext(false);
    }
  }

  async function handleStatusUpdate(
    entryId: string,
    status: "IN_PROGRESS" | "COMPLETED" | "NO_SHOW",
  ) {
    if (!tokens?.accessToken || !selectedLocationId) return;
    setError(null);
    setUpdatingEntryId(entryId);
    try {
      const note = notesByEntryId[entryId]?.trim();
      const res = await fetch(`${API_BASE_URL}/queue/${entryId}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokens.accessToken}`,
        },
        body: JSON.stringify({
          status,
          ...(status === "COMPLETED" && note ? { notes: note } : {}),
        }),
      });
      if (!res.ok) {
        setError(await readApiErrorMessage(res, "Could not update token status."));
        return;
      }
      setNotesByEntryId((prev) => {
        const next = { ...prev };
        delete next[entryId];
        return next;
      });
      await loadLiveQueue(selectedLocationId);
    } catch {
      setError("Network error while updating token status.");
    } finally {
      setUpdatingEntryId(null);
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

  const queueState = liveQueueState({ loaded: queueLoaded, error: queueError, count: entries.length });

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
      <LiveSyncBanner status={liveStatus} />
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
          placeholder="Phone Number (e.g. 98765 43210)"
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
        <Text
          style={styles.sectionTitle}
          accessibilityRole="header"
          accessibilityLabel={queueLoaded ? `Live queue, ${entries.length} active` : "Live queue, loading"}
        >
          Live Queue ({queueLoaded ? entries.length : "…"})
        </Text>
        <View style={styles.headerActions}>
          <Pressable
            style={[styles.callNextBtn, callingNext && styles.primaryBtnDisabled]}
            onPress={() => void handleCallNext()}
            disabled={callingNext}
            accessibilityRole="button"
            accessibilityState={{ disabled: callingNext }}
          >
            <Text style={styles.primaryBtnText}>
              {callingNext ? "Calling..." : "Call Next"}
            </Text>
          </Pressable>
          <Pressable
            style={styles.retryBtn}
            onPress={() => void handleRefresh()}
            accessibilityRole="button"
          >
            <Text style={styles.retryBtnText}>Refresh</Text>
          </Pressable>
        </View>
      </View>

      {queueError && queueLoaded ? (
        <Text style={styles.error} accessibilityRole="alert">
          {queueError} Showing the last loaded queue.
        </Text>
      ) : null}

      {queueState === "loading" ? (
        <View style={styles.center}>
          <ActivityIndicator />
          <Text style={styles.muted}>Loading live queue...</Text>
        </View>
      ) : queueState === "error" ? (
        <View style={styles.center}>
          <Text style={styles.error} accessibilityRole="alert">
            {queueError}
          </Text>
          <Pressable style={styles.retryBtn} onPress={() => void handleRefresh()} accessibilityRole="button">
            <Text style={styles.retryBtnText}>Retry</Text>
          </Pressable>
        </View>
      ) : queueState === "empty" ? (
        <Text style={styles.muted}>No active tokens in queue.</Text>
      ) : (
        entries.map((entry) => {
          const isUpdating = updatingEntryId === entry.id;
          return (
            <View key={entry.id} style={styles.card}>
              <Text style={styles.cardTitle}>
                #{entry.tokenNumber} — {entry.patientName}
              </Text>
              <Text style={styles.muted}>
                {entry.entryType} • {entry.status}
                {entry.gender ? ` • ${entry.gender}` : ""}
                {entry.age !== null && entry.age !== undefined ? ` • ${entry.age}y` : ""}
              </Text>
              {entry.status === "IN_PROGRESS" ? (
                <TextInput
                  style={styles.input}
                  placeholder="Completion notes (optional)"
                  maxLength={1000}
                  value={notesByEntryId[entry.id] ?? ""}
                  onChangeText={(text) =>
                    setNotesByEntryId((prev) => ({ ...prev, [entry.id]: text }))
                  }
                  accessibilityLabel={`Completion notes for token ${entry.tokenNumber}`}
                />
              ) : null}
              <View style={styles.actionRow}>
                {entry.status === "WAITING" || entry.status === "NOTIFIED" ? (
                  <Pressable
                    style={[styles.deskBtn, isUpdating && styles.primaryBtnDisabled]}
                    onPress={() => void handleStatusUpdate(entry.id, "IN_PROGRESS")}
                    disabled={isUpdating}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: isUpdating }}
                  >
                    <Text style={styles.primaryBtnText}>Start</Text>
                  </Pressable>
                ) : null}
                {entry.status === "IN_PROGRESS" ? (
                  <Pressable
                    style={[styles.completeBtn, isUpdating && styles.primaryBtnDisabled]}
                    onPress={() => void handleStatusUpdate(entry.id, "COMPLETED")}
                    disabled={isUpdating}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: isUpdating }}
                  >
                    <Text style={styles.primaryBtnText}>Complete</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  style={[styles.noShowBtn, isUpdating && styles.primaryBtnDisabled]}
                  onPress={() => void handleStatusUpdate(entry.id, "NO_SHOW")}
                  disabled={isUpdating}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: isUpdating }}
                >
                  <Text style={styles.noShowBtnText}>No-Show</Text>
                </Pressable>
              </View>
            </View>
          );
        })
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
    flexWrap: "wrap",
    gap: 8,
    alignItems: "center",
    justifyContent: "space-between",
  },
  headerActions: { flexDirection: "row", gap: 8 },
  actionRow: { flexDirection: "row", gap: 8, marginTop: 4 },
  callNextBtn: {
    backgroundColor: "#0f172a",
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 8,
  },
  deskBtn: {
    flex: 1,
    backgroundColor: "#0284c7",
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 8,
  },
  completeBtn: {
    flex: 1,
    backgroundColor: "#15803d",
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 8,
  },
  noShowBtn: {
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#dc2626",
  },
  noShowBtnText: { color: "#dc2626", fontWeight: "600", fontSize: 13 },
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
