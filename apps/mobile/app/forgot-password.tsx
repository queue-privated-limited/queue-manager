import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { ForgotPasswordRequestSchema } from "@qm/shared";
import { publicApi } from "../src/api/useApi";
import { forgotPasswordOutcome } from "../src/auth/resetPassword";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { Button, Screen, TextField } from "../src/ui/components";
import { layout } from "../src/ui/layout";
import { NO_CONNECTION_MESSAGE, useFormSubmission } from "../src/ui/useFormSubmission";
import { colors, fonts, space, type } from "../src/ui/theme";

export default function ForgotPasswordScreen() {
  const [email, setEmail] = useState("");
  const form = useFormSubmission(["email"] as const);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  useDocumentTitle("Reset password");

  function handleSubmit() {
    return form.submit({
      check: () => {
        // A new attempt clears the last answer.
        setStatus(null);
        const parsed = ForgotPasswordRequestSchema.safeParse({ email });
        return parsed.success ? { ok: true, input: parsed.data } : { ok: false, errors: { email: "Enter the email you signed up with." } };
      },
      send: (body) => publicApi.auth.forgotPassword(body),
      // The answer is the same whether or not the email has an account; only its status is read.
      succeeded: (res) => {
        setStatus(forgotPasswordOutcome(res.status));
      },
      refused: (res) => {
        setStatus(forgotPasswordOutcome(res.status));
      },
      offline: () => {
        setStatus({ ok: false, text: NO_CONNECTION_MESSAGE });
      },
    });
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
            form.clearError("email");
          }}
          error={form.errors.email}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          returnKeyType="send"
          onSubmitEditing={handleSubmit}
        />
        <Button label="Send reset link" loadingLabel="Sending..." loading={form.submitting} onPress={handleSubmit} />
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
