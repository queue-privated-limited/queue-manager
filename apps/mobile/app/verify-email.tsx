import { useRef, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Platform, StyleSheet, Text, View } from "react-native";
import { apiFetch } from "../src/api/client";
import { API_BASE_URL } from "../src/auth/AuthContext";
import { readRefusal } from "../src/api/qmApi";
import { firstParam } from "../src/auth/resetPassword";
import { confirmPasswordError, isIncompleteToken, verifyEmailOutcome, type VerifyOutcome } from "../src/auth/verifyEmail";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { Button, Screen, TextField } from "../src/ui/components";
import { layout } from "../src/ui/layout";
import { colors, fonts, space, type } from "../src/ui/theme";

/**
 * Opened from the sign-up confirmation email (QM-112). The account is created only when the person
 * enters the password they chose at sign-up and taps the button: the link proves the address, the
 * password proves who signed up, so someone who signed up with another person's address gets
 * nothing from that person's click. Mail scanners that open links can't use it up either.
 */
export default function VerifyEmailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ token?: string | string[] }>();
  // Read once: the address is rewritten without its query after the link is used.
  const [token] = useState(() => firstParam(params.token));
  const [outcome, setOutcome] = useState<VerifyOutcome | null>(() =>
    isIncompleteToken(token)
      ? {
          ok: false,
          text: "This link is incomplete. Open the link from the email again, or sign in to get a new one.",
          action: { label: "Sign in", href: "/login" },
          retry: false,
        }
      : null,
  );
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Counts answers, so the same message after another tap is announced again.
  const [answers, setAnswers] = useState(0);
  const inFlight = useRef(false);
  useDocumentTitle(outcome?.ok ? "Email confirmed" : "Confirm your email");

  async function handleConfirm() {
    if (inFlight.current || !token) return;
    const missing = confirmPasswordError(password);
    setPasswordError(missing);
    if (missing) {
      setAnswers((n) => n + 1);
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/auth/verify-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const next = verifyEmailOutcome(res.status, res.ok ? undefined : (await readRefusal(res)).code ?? undefined);
      setOutcome(next);
      // The token is spent or useless; keep it out of the address bar and browser history.
      if (!next.retry && Platform.OS === "web") {
        (globalThis as { history?: { replaceState(data: null, unused: string, url: string): void } }).history?.replaceState(
          null,
          "",
          "/verify-email",
        );
      }
    } catch {
      setOutcome({ ok: false, text: "No connection. Check your internet and try again.", action: null, retry: true });
    } finally {
      setAnswers((n) => n + 1);
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  const canConfirm = outcome === null || outcome.retry;

  return (
    <Screen style={styles.screen}>
      <View style={[layout.formColumn, styles.form]}>
        <Text style={styles.title} accessibilityRole="header">
          {outcome?.ok ? "Email confirmed" : "Confirm your email"}
        </Text>
        {outcome === null ? (
          <Text style={styles.body}>
            Enter the password you chose when you signed up to confirm this address and create your account.
          </Text>
        ) : (
          <Text
            key={answers}
            style={outcome.ok ? styles.body : styles.error}
            accessibilityRole={outcome.ok ? undefined : "alert"}
            accessibilityLiveRegion="polite"
            aria-live="polite"
          >
            {outcome.text}
          </Text>
        )}
        {canConfirm ? (
          <>
            <TextField
              errorKey={answers}
              label="Password"
              hint="The one you chose when you signed up"
              value={password}
              onChangeText={(v) => {
                setPassword(v);
                setPasswordError(null);
              }}
              error={passwordError}
              secureTextEntry
              autoComplete="current-password"
              returnKeyType="go"
              onSubmitEditing={() => void handleConfirm()}
            />
            <Button label="Confirm my email" loadingLabel="Confirming..." loading={submitting} onPress={() => void handleConfirm()} />
          </>
        ) : null}
        {/* A button, not a link: on web the click that ends the tap on "Confirm my email" lands
            where this draws next, and a link there would follow it. */}
        {outcome?.action ? (
          <Button
            label={outcome.action.label}
            variant={outcome.ok ? "primary" : "secondary"}
            onPress={() => router.replace(outcome.action!.href)}
          />
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { justifyContent: "center" },
  form: { gap: space.l },
  title: { fontFamily: fonts.semibold, fontSize: type.heading, color: colors.ink },
  body: { fontFamily: fonts.body, fontSize: type.body, lineHeight: 24, color: colors.ink },
  error: { fontFamily: fonts.medium, fontSize: type.body, lineHeight: 24, color: colors.rose },
});
