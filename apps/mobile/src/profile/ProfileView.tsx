import { useCallback, useEffect, useRef, useState, type ComponentRef } from "react";
import { useRouter } from "expo-router";
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from "react-native";
import { DeleteAccountRequestSchema, UpdateProfileRequestSchema, type ProfileDto } from "@qm/shared";
import { useApi } from "../api/useApi";
import { useAuth } from "../auth/AuthContext";
import { Button, TextField } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { alertChannel } from "../clinic/clinicProfile";
import { PRIVACY_CONTACT_EMAIL } from "../legal/privacyPolicy";
import { profilePhoneHint, type AlertChannel } from "../queue/alertCopy";
import { canSelfDelete, deleteAccountError } from "./deleteAccount";
import { phoneSaveResult } from "./phoneSave";
import { PhoneVerifyFlow } from "./PhoneVerifyFlow";

const ROLE_LABELS: Record<ProfileDto["role"], string> = {
  USER: "Visitor",
  OPERATOR: "Front desk",
  SERVICE_PROVIDER: "Provider",
};

/** Profile tab (QM-31): account details plus a self-service phone update. */
export function ProfileView() {
  const { user, signOut } = useAuth();
  const api = useApi();
  const signedIn = Boolean(user);
  const router = useRouter();
  const [profile, setProfile] = useState<ProfileDto | null>(null);
  // QM-222: the one channel turn alerts use, which the phone hint names; null says "text message".
  const [channel, setChannel] = useState<AlertChannel>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // QM-214: the API can verify phones (`alerts.phoneVerification`); a visitor's phone then changes
  // only through the verify flow. Absent (an older API) or false: the phone is saved as before.
  const [phoneVerification, setPhoneVerification] = useState(false);
  const [phone, setPhoneState] = useState("");
  // The field's latest text, read when a save finishes to keep an edit made meanwhile (QM-115).
  const phoneRef = useRef("");
  const setPhone = useCallback((value: string) => {
    phoneRef.current = value;
    setPhoneState(value);
  }, []);
  const [saveMessage, setSaveMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  // Enter (onSubmitEditing) bypasses the disabled button, so guard against double saves.
  const inFlight = useRef(false);
  // Account deletion (QM-50): a second step that asks for the password again.
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteInFlight = useRef(false);
  const deletePasswordRef = useRef<ComponentRef<typeof TextInput>>(null);

  // Opening the delete step moves focus to the password it asks for.
  useEffect(() => {
    if (deleteOpen) deletePasswordRef.current?.focus();
  }, [deleteOpen]);

  const load = useCallback(async () => {
    if (!signedIn) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.me.get();
      if (!res.ok) {
        setLoadError("Unable to load your profile.");
        return;
      }
      const { user, alerts } = res.data;
      setProfile(user);
      setChannel(alertChannel(res.data));
      setPhoneVerification(alerts?.phoneVerification === true);
      setPhone(user.phone ?? "");
    } catch {
      setLoadError("Network error while loading your profile.");
    } finally {
      setLoading(false);
    }
  }, [signedIn, setPhone]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSave() {
    if (inFlight.current || !signedIn) return;
    setSaveMessage(null);
    const parsed = UpdateProfileRequestSchema.safeParse({ phone });
    if (!parsed.success) {
      setSaveMessage({ ok: false, text: parsed.error.issues[0]?.message ?? "Enter a valid phone number." });
      return;
    }
    const sent = phone;
    inFlight.current = true;
    setSaving(true);
    try {
      const res = await api.me.update(parsed.data);
      if (!res.ok) {
        setSaveMessage({ ok: false, text: "Could not save your phone number." });
        return;
      }
      const { user } = res.data;
      setProfile(user);
      const result = phoneSaveResult({ sent, current: phoneRef.current, saved: user.phone });
      setPhone(result.phone);
      setSaveMessage({ ok: true, text: result.message });
    } catch {
      setSaveMessage({ ok: false, text: "Network error while saving." });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (deleteInFlight.current || !signedIn) return;
    setDeleteError(null);
    const parsed = DeleteAccountRequestSchema.safeParse({ password: deletePassword });
    if (!parsed.success) {
      setDeleteError("Enter your password to confirm.");
      return;
    }
    deleteInFlight.current = true;
    setDeleting(true);
    let failure: string;
    try {
      const res = await api.me.delete(parsed.data);
      if (res.ok) {
        // Leave the screen first, then drop the session. This view is gone after this, so
        // there's no state to reset.
        router.replace({ pathname: "/delete-account", params: { done: "1" } });
        signOut();
        return;
      }
      failure = deleteAccountError(res.status, res.code ?? undefined);
    } catch {
      failure = "No connection. Check your internet and try again.";
    }
    deleteInFlight.current = false;
    setDeleting(false);
    setDeleteError(failure);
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
      {/* Staff get no alerts on their own accounts, and the verify routes are for visitors only. */}
      {phoneVerification && profile.role === "USER" ? (
        <PhoneVerifyFlow profile={profile} onVerified={setProfile} />
      ) : (
        <>
          <TextField
            label="Phone number"
            hint={profilePhoneHint(Boolean(profile.phone), channel)}
            error={saveMessage && !saveMessage.ok ? saveMessage.text : null}
            autoComplete="tel"
            keyboardType="phone-pad"
            returnKeyType="done"
            onSubmitEditing={() => void handleSave()}
            value={phone}
            onChangeText={(v) => {
              setPhone(v);
              // QM-114: an edit makes the last result (error or "saved") stale; the next save says again.
              setSaveMessage(null);
            }}
          />
          {saveMessage?.ok ? (
            <Text style={styles.success} accessibilityLiveRegion="polite">
              {saveMessage.text}
            </Text>
          ) : null}
          <Button label="Save phone" loadingLabel="Saving..." loading={saving} onPress={() => void handleSave()} />
        </>
      )}

      <Text style={styles.sectionTitle} accessibilityRole="header">
        Delete account
      </Text>
      {!canSelfDelete(profile.role) ? (
        <Text style={styles.body}>
          Clinic owner accounts are deleted by request, so your clinic and staff aren't cut off. Email{" "}
          {PRIVACY_CONTACT_EMAIL} from this account's address.
        </Text>
      ) : !deleteOpen ? (
        <Button label="Delete account" variant="secondary" onPress={() => setDeleteOpen(true)} />
      ) : (
        <View style={styles.deleteBox}>
          <Text style={styles.body}>
            This permanently deletes your account and signs you out. Any queue you're in is cancelled. Your past
            visits stay in the clinic's totals without your name or phone number. This can't be undone.
          </Text>
          <TextField
            ref={deletePasswordRef}
            label="Password"
            hint="Enter your password to confirm"
            value={deletePassword}
            onChangeText={(v) => {
              setDeletePassword(v);
              setDeleteError(null);
            }}
            error={deleteError}
            secureTextEntry
            autoComplete="current-password"
            returnKeyType="done"
            onSubmitEditing={() => void handleDelete()}
          />
          <Button
            label="Delete my account permanently"
            loadingLabel="Deleting..."
            variant="danger"
            loading={deleting}
            onPress={() => void handleDelete()}
          />
          <Button
            label="Cancel"
            variant="secondary"
            disabled={deleting}
            onPress={() => {
              setDeleteOpen(false);
              setDeletePassword("");
              setDeleteError(null);
            }}
          />
        </View>
      )}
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
  body: { fontFamily: fonts.body, fontSize: type.small, lineHeight: 20, color: colors.ink },
  deleteBox: { gap: space.m, backgroundColor: colors.surface, borderRadius: radius.row, padding: space.l },
});
