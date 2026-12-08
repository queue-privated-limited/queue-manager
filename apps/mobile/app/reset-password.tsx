import { useRef, useState, type ComponentRef } from "react";
import { Link, useLocalSearchParams } from "expo-router";
import { Platform, StyleSheet, Text, TextInput, View } from "react-native";
import { apiFetch } from "../src/api/client";
import { API_BASE_URL } from "../src/auth/AuthContext";
import {
  firstParam,
  resetPasswordError,
  setPasswordCopy,
  unusableLinkHelp,
  validateNewPassword,
  type ResetErrors,
} from "../src/auth/resetPassword";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { Button, Screen, TextField } from "../src/ui/components";
import { layout } from "../src/ui/layout";
import { colors, fonts, space, type } from "../src/ui/theme";

/** Opened from the password reset email (QM-56) or an operator invite (QM-67): set a password with the one-time token. */
export default function ResetPasswordScreen() {
  const params = useLocalSearchParams<{ token?: string | string[]; invite?: string | string[] }>();
  const token = firstParam(params.token);
  // An operator invite (QM-67) uses the same one-time token; only the wording differs.
  // Read once: the address is rewritten without its query after a successful save.
  const [invite] = useState(() => firstParam(params.invite) === "1");
  const copy = setPasswordCopy(invite);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<ResetErrors>({});
  // Offer "Request a new link" only when the link itself is the problem.
  const [linkUnusable, setLinkUnusable] = useState(false);
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  useDocumentTitle(copy.title);

  // Enter (onSubmitEditing) bypasses the disabled button, so guard against double submits.
  const inFlight = useRef(false);
  const confirmRef = useRef<ComponentRef<typeof TextInput>>(null);

  async function handleSubmit() {
    if (inFlight.current) return;
    const invalid = validateNewPassword(token, password, confirm);
    setErrors(invalid);
    setLinkUnusable(Boolean(invalid.form));
    if (Object.keys(invalid).length > 0) return;

    inFlight.current = true;
    setSubmitting(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/auth/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, newPassword: password }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
        setErrors({ form: resetPasswordError(res.status, body?.error?.code, invite) });
        setLinkUnusable(body?.error?.code === "INVALID_RESET_TOKEN");
        return;
      }
      setDone(true);
      // The token is spent; keep it out of the address bar and browser history.
      // The mobile tsconfig has no DOM lib, so reach the browser history via globalThis.
      if (Platform.OS === "web") {
        (globalThis as { history?: { replaceState(data: null, unused: string, url: string): void } }).history?.replaceState(
          null,
          "",
          "/reset-password",
        );
      }
    } catch {
      setErrors({ form: "No connection. Check your internet and try again." });
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Screen style={styles.screen}>
      <View style={[layout.formColumn, styles.form]}>
        <Text style={styles.title} accessibilityRole="header">
          {copy.title}
        </Text>
        {done ? (
          <>
            <Text style={styles.body} accessibilityLiveRegion="polite" aria-live="polite">
              {copy.done}
            </Text>
            <Link href="/login" style={styles.link}>
              {copy.signIn}
            </Link>
          </>
        ) : (
          <>
            {errors.form ? (
              <View style={styles.formErrorBox}>
                <Text style={styles.formError} accessibilityRole="alert" accessibilityLiveRegion="polite">
                  {errors.form}
                </Text>
                {linkUnusable ? (
                  <Link href="/forgot-password" style={styles.link}>
                    {unusableLinkHelp(invite).action}
                  </Link>
                ) : null}
              </View>
            ) : null}
            <TextField
              label={copy.passwordLabel}
              hint="At least 8 characters, and not a common password"
              value={password}
              onChangeText={setPassword}
              error={errors.password}
              secureTextEntry
              autoComplete="new-password"
              returnKeyType="next"
              onSubmitEditing={() => confirmRef.current?.focus()}
            />
            <TextField
              ref={confirmRef}
              label={copy.confirmLabel}
              value={confirm}
              onChangeText={setConfirm}
              error={errors.confirm}
              secureTextEntry
              autoComplete="new-password"
              returnKeyType="go"
              onSubmitEditing={() => void handleSubmit()}
            />
            <Button
              label={copy.submit}
              loadingLabel="Saving..."
              loading={submitting}
              onPress={() => void handleSubmit()}
            />
          </>
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { justifyContent: "center" },
  form: { gap: space.l },
  title: { fontFamily: fonts.semibold, fontSize: type.heading, color: colors.ink },
  body: { fontFamily: fonts.body, fontSize: type.body, lineHeight: 24, color: colors.ink },
  formErrorBox: { gap: 0 },
  formError: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
  // 20px line + 2 × 12px padding = 44px touch target.
  link: { fontFamily: fonts.medium, fontSize: type.small, lineHeight: 20, color: colors.ink, textDecorationLine: "underline", alignSelf: "flex-start", paddingVertical: space.m },
});
