import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { ProfileDtoSchema, UpdateProfileRequestSchema, type ProfileDto } from "@qm/shared";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";

const ROLE_LABELS: Record<ProfileDto["role"], string> = {
  USER: "User / Patient",
  OPERATOR: "Operator",
  SERVICE_PROVIDER: "Service Provider",
};

/** Profile tab (QM-31): account details plus a self-service phone update. */
export function ProfileView() {
  const { tokens } = useAuth();
  const [profile, setProfile] = useState<ProfileDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [saveMessage, setSaveMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  // Enter (onSubmitEditing) bypasses the disabled button, so guard against double saves.
  const inFlight = useRef(false);

  const load = useCallback(async () => {
    if (!tokens?.accessToken) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch(`${API_BASE_URL}/auth/me`, {
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      });
      if (!res.ok) {
        setLoadError("Unable to load your profile.");
        return;
      }
      const user = ProfileDtoSchema.parse(((await res.json()) as { user: unknown }).user);
      setProfile(user);
      setPhone(user.phone ?? "");
    } catch {
      setLoadError("Network error while loading your profile.");
    } finally {
      setLoading(false);
    }
  }, [tokens?.accessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSave() {
    if (inFlight.current || !tokens?.accessToken) return;
    setSaveMessage(null);
    const parsed = UpdateProfileRequestSchema.safeParse({ phone });
    if (!parsed.success) {
      setSaveMessage({ ok: false, text: parsed.error.issues[0]?.message ?? "Enter a valid phone number." });
      return;
    }
    inFlight.current = true;
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE_URL}/auth/me`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokens.accessToken}`,
        },
        body: JSON.stringify(parsed.data),
      });
      if (!res.ok) {
        setSaveMessage({ ok: false, text: "Could not save your phone number." });
        return;
      }
      const user = ProfileDtoSchema.parse(((await res.json()) as { user: unknown }).user);
      setProfile(user);
      setPhone(user.phone ?? "");
      setSaveMessage({ ok: true, text: "Phone number saved." });
    } catch {
      setSaveMessage({ ok: false, text: "Network error while saving." });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  if (loading && !profile) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" />
        <Text style={styles.muted}>Loading profile...</Text>
      </View>
    );
  }

  if (loadError || !profile) {
    return (
      <View style={styles.center}>
        <Text style={styles.error} accessibilityRole="alert">
          {loadError ?? "Unable to load your profile."}
        </Text>
        <Pressable style={styles.secondaryBtn} onPress={() => void load()} accessibilityRole="button">
          <Text style={styles.secondaryBtnText}>Retry</Text>
        </Pressable>
      </View>
    );
  }

  const rows: Array<[string, string]> = [
    ["Name", profile.name],
    ["Email", profile.email],
    ["Role", ROLE_LABELS[profile.role]],
    ...(profile.organizationName ? ([["Organization", profile.organizationName]] as Array<[string, string]>) : []),
  ];

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        Account
      </Text>
      <View style={styles.card}>
        {rows.map(([label, value]) => (
          <View key={label} style={styles.row}>
            <Text style={styles.label}>{label}</Text>
            <Text style={styles.value}>{value}</Text>
          </View>
        ))}
      </View>

      <Text style={styles.sectionTitle} accessibilityRole="header">
        Phone for turn alerts
      </Text>
      {!profile.phone ? (
        <Text style={styles.muted}>Add a phone number to join queues and get SMS/WhatsApp alerts.</Text>
      ) : null}
      <TextInput
        style={styles.input}
        placeholder="Phone (e.g. +919876543210)"
        accessibilityLabel="Phone number, for queue turn alerts"
        autoComplete="tel"
        keyboardType="phone-pad"
        returnKeyType="done"
        onSubmitEditing={() => void handleSave()}
        value={phone}
        onChangeText={setPhone}
      />
      {saveMessage ? (
        <Text
          style={saveMessage.ok ? styles.success : styles.error}
          accessibilityLiveRegion="polite"
          // iOS VoiceOver ignores live regions; announce failures as alerts.
          accessibilityRole={saveMessage.ok ? undefined : "alert"}
        >
          {saveMessage.text}
        </Text>
      ) : null}
      <Pressable
        style={styles.primaryBtn}
        onPress={() => void handleSave()}
        disabled={saving}
        accessibilityRole="button"
        aria-disabled={saving}
        aria-busy={saving}
      >
        <Text style={styles.primaryBtnText}>{saving ? "Saving..." : "Save Phone"}</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { paddingBottom: 16, width: "100%" },
  center: { alignItems: "center", gap: 12, paddingVertical: 24 },
  sectionTitle: { fontSize: 16, fontWeight: "700", color: "#0f172a", marginTop: 8, marginBottom: 8 },
  card: {
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
    backgroundColor: "#f8fafc",
  },
  row: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 6, gap: 12 },
  label: { color: "#475569", fontWeight: "600" },
  value: { color: "#0f172a", flexShrink: 1, textAlign: "right" },
  muted: { color: "#475569", marginBottom: 8 },
  error: { color: "#dc2626", marginBottom: 8 },
  success: { color: "#15803d", marginBottom: 8 },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 8,
    paddingHorizontal: 12,
    marginBottom: 8,
  },
  primaryBtn: {
    minHeight: 48,
    backgroundColor: "#0f172a",
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBtnText: { color: "#fff", fontSize: 16, fontWeight: "600" },
  secondaryBtn: {
    minHeight: 44,
    minWidth: 120,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtnText: { color: "#0f172a", fontWeight: "600" },
});
