import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { ProfileDtoSchema, UpdateProfileRequestSchema, type ProfileDto } from "@qm/shared";
import { API_BASE_URL, useAuth } from "../auth/AuthContext";
import { Button, TextField } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";

const ROLE_LABELS: Record<ProfileDto["role"], string> = {
  USER: "Visitor",
  OPERATOR: "Front desk",
  SERVICE_PROVIDER: "Provider",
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
        <ActivityIndicator size="large" color={colors.ink} />
        <Text style={styles.muted}>Loading your profile...</Text>
      </View>
    );
  }

  if (loadError || !profile) {
    return (
      <View style={styles.center}>
        <Text style={styles.error} accessibilityRole="alert">
          {loadError ?? "Couldn't load your profile."}
        </Text>
        <Button label="Try again" variant="secondary" onPress={() => void load()} />
      </View>
    );
  }

  const rows: Array<[string, string]> = [
    ["Name", profile.name],
    ["Email", profile.email],
    ["Account type", ROLE_LABELS[profile.role]],
    ...(profile.organizationName ? ([["Organization", profile.organizationName]] as Array<[string, string]>) : []),
  ];

  return (
    <View style={styles.container}>
      <View style={styles.list}>
        {rows.map(([label, value], i) => (
          <View key={label} style={[styles.row, i > 0 && styles.rowDivider]}>
            <Text style={styles.label}>{label}</Text>
            <Text style={styles.value}>{value}</Text>
          </View>
        ))}
      </View>

      <Text style={styles.sectionTitle} accessibilityRole="header">
        Turn alerts
      </Text>
      <TextField
        label="Phone number"
        hint={
          profile.phone
            ? "We send SMS or WhatsApp alerts here. Indian numbers don't need +91."
            : "Add your phone to join queues and get SMS or WhatsApp alerts."
        }
        error={saveMessage && !saveMessage.ok ? saveMessage.text : null}
        autoComplete="tel"
        keyboardType="phone-pad"
        returnKeyType="done"
        onSubmitEditing={() => void handleSave()}
        value={phone}
        onChangeText={setPhone}
      />
      {saveMessage?.ok ? (
        <Text style={styles.success} accessibilityLiveRegion="polite">
          {saveMessage.text}
        </Text>
      ) : null}
      <Button label="Save phone" loadingLabel="Saving..." loading={saving} onPress={() => void handleSave()} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { width: "100%", gap: space.l },
  center: { alignItems: "center", gap: space.m, paddingVertical: space.xl },
  sectionTitle: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink, marginTop: space.s },
  list: { backgroundColor: colors.surface, borderRadius: radius.row, paddingHorizontal: space.l },
  row: { flexDirection: "row", justifyContent: "space-between", gap: space.m, paddingVertical: space.m, flexWrap: "wrap" },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.line },
  label: { fontFamily: fonts.medium, fontSize: type.small, color: colors.muted },
  value: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink, flexShrink: 1, textAlign: "right" },
  muted: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose, textAlign: "center" },
  success: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink }, // teal is reserved for live states
});
