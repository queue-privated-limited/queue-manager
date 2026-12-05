import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, View, useWindowDimensions } from "react-native";
import { PhoneSchema, type Gender, type QueueEntryDto, type ServiceLocationDto } from "@qm/shared";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";
import { Button, Numeral, StatusPill, TextField } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { useQueueLiveSync } from "./useQueueLiveSync";
import { LiveSyncBanner } from "./LiveSyncBanner";
import { createLatestRequestGuard } from "./latestRequest";
import { liveQueueState } from "./liveQueueState";
import { boardEntry } from "./boardEntry";

const GENDERS: Gender[] = ["MALE", "FEMALE", "OTHER"];

async function readApiErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    return body?.error?.message || fallback;
  } catch {
    return fallback;
  }
}

/** Staff desk (QM-54): Now serving board, live queue rows, walk-in intake (two columns ≥900px). */
export function OperatorQueueView() {
  const { tokens } = useAuth();
  const wide = useWindowDimensions().width >= 900;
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
        <ActivityIndicator size="large" color={colors.ink} />
        <Text style={styles.muted}>Loading the desk...</Text>
      </View>
    );
  }

  const queueState = liveQueueState({ loaded: queueLoaded, error: queueError, count: entries.length });

  if (locations.length === 0) {
    return (
      <View style={styles.center}>
        <Text style={error ? styles.error : styles.muted} accessibilityRole={error ? "alert" : undefined}>
          {error ?? "No service locations are assigned to your account yet. Ask your provider to add you."}
        </Text>
        <Button label="Try again" variant="secondary" onPress={() => void loadLocations()} />
      </View>
    );
  }

  const { entry: shown, serving } = boardEntry(entries);
  const waitingCount = entries.filter((e) => e.status === "WAITING" || e.status === "NOTIFIED").length;

  const board = (
    <View style={styles.board} accessibilityRole="summary">
      <View style={styles.boardMain}>
        <Text style={styles.boardLabel}>{serving ? "Now serving" : "Up next"}</Text>
        {shown ? (
          <>
            <Numeral size={type.display.m} color={colors.onInk}>
              {shown.tokenNumber}
            </Numeral>
            <Text style={styles.boardName} numberOfLines={1}>
              {shown.patientName}
            </Text>
          </>
        ) : (
          <Text style={styles.boardName}>{queueState === "error" ? "Queue unavailable" : queueState === "loading" ? "Loading..." : "No one waiting"}</Text>
        )}
      </View>
      {/* Right-aligned beside the token on wide screens; left-aligned when the board stacks. */}
      <View style={[styles.boardSide, { alignItems: wide ? "flex-end" : "flex-start" }]}>
        <Text style={styles.boardLabel} accessibilityLiveRegion="polite">
          {queueLoaded ? `${waitingCount} waiting` : " "}
        </Text>
        <Button
          label="Call next"
          loadingLabel="Calling..."
          variant="secondary"
          loading={callingNext}
          onPress={() => void handleCallNext()}
        />
      </View>
    </View>
  );

  const queue = (
    <View style={styles.column}>
      <View style={styles.queueHeader}>
        <Text
          style={styles.sectionTitle}
          accessibilityRole="header"
          accessibilityLabel={queueLoaded ? `Live queue, ${entries.length} active` : "Live queue, loading"}
        >
          Live queue
        </Text>
        <Button
          label="Refresh"
          loadingLabel="Refreshing..."
          variant="secondary"
          loading={refreshing}
          onPress={() => void handleRefresh()}
        />
      </View>

      {queueError && queueLoaded ? (
        <Text style={styles.error} accessibilityRole="alert">
          {queueError} Showing the last loaded queue.
        </Text>
      ) : null}

      {queueState === "loading" ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.ink} />
          <Text style={styles.muted}>Loading the live queue...</Text>
        </View>
      ) : queueState === "error" ? (
        <View style={styles.center}>
          <Text style={styles.error} accessibilityRole="alert">
            {queueError}
          </Text>
          <Button label="Try again" variant="secondary" onPress={() => void handleRefresh()} />
        </View>
      ) : queueState === "empty" ? (
        <Text style={styles.muted}>No one is in the queue. Add a walk-in to start.</Text>
      ) : (
        <View style={styles.list}>
          {entries.map((entry, i) => {
            const isUpdating = updatingEntryId === entry.id;
            const details = [
              entry.entryType === "WALK_IN" ? "Walk-in" : "Online",
              entry.gender ? GENDER_LABELS[entry.gender] : null,
              entry.age !== null && entry.age !== undefined ? `${entry.age} yrs` : null,
            ]
              .filter(Boolean)
              .join(", ");
            return (
              <View key={entry.id} style={[styles.row, i > 0 && styles.rowDivider]}>
                <View style={styles.rowTop}>
                  <Numeral size={36} style={styles.rowToken}>
                    {entry.tokenNumber}
                  </Numeral>
                  <View style={styles.rowText}>
                    <Text style={styles.rowName}>{entry.patientName}</Text>
                    <Text style={styles.rowMeta}>{details}</Text>
                  </View>
                  <StatusPill status={entry.status} />
                </View>
                {entry.status === "IN_PROGRESS" ? (
                  <TextField
                    label="Visit notes (optional, non-clinical)"
                    maxLength={1000}
                    value={notesByEntryId[entry.id] ?? ""}
                    onChangeText={(text) => setNotesByEntryId((prev) => ({ ...prev, [entry.id]: text }))}
                    accessibilityLabel={`Visit notes for token ${entry.tokenNumber}`}
                  />
                ) : null}
                <View style={styles.actions}>
                  {entry.status === "WAITING" || entry.status === "NOTIFIED" ? (
                    <Button
                      label="Start"
                      accessibilityLabel={`Start token ${entry.tokenNumber}`}
                      loading={isUpdating}
                      onPress={() => void handleStatusUpdate(entry.id, "IN_PROGRESS")}
                    />
                  ) : null}
                  {entry.status === "IN_PROGRESS" ? (
                    <Button
                      label="Complete"
                      accessibilityLabel={`Complete token ${entry.tokenNumber}`}
                      loading={isUpdating}
                      onPress={() => void handleStatusUpdate(entry.id, "COMPLETED")}
                    />
                  ) : null}
                  <Button
                    label="No-show"
                    accessibilityLabel={`Mark token ${entry.tokenNumber} as no-show`}
                    variant="secondary"
                    disabled={isUpdating}
                    onPress={() => void handleStatusUpdate(entry.id, "NO_SHOW")}
                  />
                </View>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );

  const intake = (
    <View style={[styles.column, styles.panel]}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        Add a walk-in
      </Text>
      <TextField label="Name" value={patientName} onChangeText={setPatientName} autoComplete="off" />
      <TextField
        label="Phone number"
        hint="Indian numbers don't need +91."
        value={phoneNumber}
        onChangeText={setPhoneNumber}
        keyboardType="phone-pad"
      />
      <TextField label="Age (optional)" value={ageText} onChangeText={setAgeText} keyboardType="number-pad" />
      <View style={styles.choiceGroup} accessibilityRole="radiogroup" accessibilityLabel="Gender (optional)">
        <Text style={styles.fieldLabel}>Gender (optional)</Text>
        <View style={styles.choices}>
          {GENDERS.map((g) => {
            const selected = gender === g;
            return (
              <Pressable
                key={g}
                style={[styles.choice, selected && styles.choiceSelected]}
                onPress={() => setGender(selected ? null : g)}
                accessibilityRole="radio"
                aria-checked={selected}
              >
                <Text style={[styles.choiceLabel, selected && styles.choiceLabelSelected]}>{GENDER_LABELS[g]}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <View style={styles.switchRow}>
        <Text style={styles.switchLabel}>Visitor agrees to SMS and WhatsApp turn alerts</Text>
        <Switch
          value={smsConsent}
          onValueChange={setSmsConsent}
          accessibilityLabel="Visitor agrees to SMS and WhatsApp turn alerts"
          trackColor={{ true: colors.ink, false: colors.controlBorder }}
        />
      </View>
      <Button
        label="Issue token"
        loadingLabel="Issuing token..."
        loading={submitting}
        onPress={() => void handleWalkInSubmit()}
      />
    </View>
  );

  return (
    <View style={styles.container}>
      <LiveSyncBanner status={liveStatus} />
      {error ? (
        <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}

      {locations.length > 1 ? (
        <View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel="Location">
          {locations.map((loc) => {
            const selected = selectedLocationId === loc.id;
            return (
              <Pressable
                key={loc.id}
                style={[styles.choice, selected && styles.choiceSelected]}
                onPress={() => setSelectedLocationId(loc.id)}
                accessibilityRole="radio"
                aria-checked={selected}
              >
                <Text style={[styles.choiceLabel, selected && styles.choiceLabelSelected]}>{loc.name}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {board}
      {wide ? (
        <View style={styles.columns}>
          {intake}
          <View style={styles.queueColumn}>{queue}</View>
        </View>
      ) : (
        <>
          {queue}
          {intake}
        </>
      )}
    </View>
  );
}

const GENDER_LABELS: Record<Gender, string> = { MALE: "Male", FEMALE: "Female", OTHER: "Other" };

const styles = StyleSheet.create({
  container: { width: "100%", gap: space.l },
  center: { alignItems: "center", gap: space.m, paddingVertical: space.xl },
  board: {
    backgroundColor: colors.ink,
    borderRadius: radius.panel,
    padding: space.xl,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: space.l,
  },
  boardMain: { gap: 2, minWidth: 160, flexShrink: 1 },
  boardSide: { gap: space.s },
  boardLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.onInk },
  boardName: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.onInk },
  columns: { flexDirection: "row", gap: space.xl, alignItems: "flex-start" },
  column: { flex: 1, gap: space.m, minWidth: 0 },
  queueColumn: { flex: 1.4, minWidth: 0 },
  panel: { backgroundColor: colors.surface, borderRadius: radius.panel, padding: space.l },
  queueHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.m },
  sectionTitle: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink },
  list: { backgroundColor: colors.surface, borderRadius: radius.row, paddingHorizontal: space.l },
  row: { paddingVertical: space.l, gap: space.m },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.line },
  rowTop: { flexDirection: "row", alignItems: "center", gap: space.m },
  rowToken: { minWidth: 44, textAlign: "center" },
  rowText: { flex: 1, gap: 2 },
  rowName: { fontFamily: fonts.semibold, fontSize: type.body, color: colors.ink },
  rowMeta: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space.s },
  fieldLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink },
  choiceGroup: { gap: space.xs },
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
  switchRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.m, minHeight: 44 },
  switchLabel: { fontFamily: fonts.body, fontSize: type.small, color: colors.ink, flex: 1 },
  muted: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted, textAlign: "center" },
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
});
