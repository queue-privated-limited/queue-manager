import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { ForgotPasswordRequestSchema } from "@qm/shared";
import { apiFetch } from "../src/api/client";
import { API_BASE_URL } from "../src/auth/AuthContext";
import { forgotPasswordOutcome } from "../src/auth/resetPassword";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { Button, Screen, TextField } from "../src/ui/components";
import { layout } from "../src/ui/layout";
import { colors, fonts, space, type } from "../src/ui/theme";

export default function ForgotPasswordScreen() {
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  useDocumentTitle("Reset password");

  // Enter (onSubmitEditing) bypasses the disabled button, so guard against double submits.
  const inFlight = useRef(false);

  async function handleSubmit() {
    if (inFlight.current) return;
    setStatus(null);
    setEmailError(null);
    const parsed = ForgotPasswordRequestSchema.safeParse({ email });
    if (!parsed.success) {
      setEmailError("Enter the email you signed up with.");
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/auth/forgot-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      setStatus(forgotPasswordOutcome(res.status));
    } catch {
      setStatus({ ok: false, text: "No connection. Check your internet and try again." });
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Screen style={styles.screen}>
      <View style={[layout.formColumn, styles.form]}>
        <Text style={styles.title} accessibilityRole="header">
          Reset password
        </Text>
        <Text style={styles.lead}>Enter your email and we'll send you a link to set a new password.</Text>
        {status ? (
          <Text
            style={status.ok ? styles.ok : styles.error}
            accessibilityRole={status.ok ? undefined : "alert"}
            accessibilityLiveRegion="polite"
          >
            {status.text}
          </Text>
        ) : null}
        <TextField
          label="Email"
          value={email}
          onChangeText={(v) => {
            setEmail(v);
            setEmailError(null);
          }}
          error={emailError}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          returnKeyType="send"
          onSubmitEditing={handleSubmit}
        />
        <Button label="Send reset link" loadingLabel="Sending..." loading={submitting} onPress={handleSubmit} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { justifyContent: "center" },
  form: { gap: space.l },
  title: { fontFamily: fonts.semibold, fontSize: type.heading, color: colors.ink },
  lead: { fontFamily: fonts.body, fontSize: type.body, lineHeight: 24, color: colors.muted },
  ok: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink }, // teal is reserved for live states
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
});
