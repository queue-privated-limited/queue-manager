import { useRef, useState } from "react";
import { useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { apiFetch } from "../api/client";
import { API_BASE_URL } from "./AuthContext";
import { checkEmailCopy, resendOutcome } from "./verifyEmail";
import { Button } from "../ui/components";
import { colors, fonts, space, type } from "../ui/theme";

/**
 * QM-112: shown after sign-up, and when a sign-in is refused because the address isn't confirmed
 * yet. Offers a new link: the API sends one only for the sign-up made with this email and
 * password, and at most 5 an hour per address.
 */
export function CheckEmail({
  email,
  password,
  fromSignIn,
  onBack,
}: {
  email: string;
  password: string;
  fromSignIn: boolean;
  /** Back to the form, e.g. to fix a mistyped address. */
  onBack: () => void;
}) {
  const router = useRouter();
  const copy = checkEmailCopy(email, fromSignIn);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  // Counts answers, so the same message after another tap is announced again.
  const [answers, setAnswers] = useState(0);
  const inFlight = useRef(false);

  async function handleResend() {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/auth/resend-verification`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      setStatus(resendOutcome(res.status));
    } catch {
      setStatus({ ok: false, text: "No connection. Check your internet and try again." });
    } finally {
      setAnswers((n) => n + 1);
      inFlight.current = false;
      setSending(false);
    }
  }

  return (
    <View style={styles.box}>
      <Text style={styles.title} accessibilityRole="header">
        {copy.title}
      </Text>
      <Text style={styles.body} accessibilityLiveRegion="polite" aria-live="polite">
        {copy.body}
      </Text>
      <Text style={styles.hint}>{copy.hint}</Text>
      {status ? (
        <Text
          key={answers}
          style={status.ok ? styles.ok : styles.error}
          accessibilityRole={status.ok ? undefined : "alert"}
          accessibilityLiveRegion="polite"
        >
          {status.text}
        </Text>
      ) : null}
      <Button label="Send a new link" loadingLabel="Sending..." loading={sending} variant="secondary" onPress={() => void handleResend()} />
      <Button label={fromSignIn ? "Back to sign in" : "Use a different email"} variant="secondary" onPress={onBack} />
      {/* A button, not a link: on web the click that ends the tap on "Create account" lands
          where this state draws next, and a link there would follow it. */}
      {fromSignIn ? null : <Button label="Already confirmed? Sign in" variant="secondary" onPress={() => router.replace("/login")} />}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: space.l },
  title: { fontFamily: fonts.semibold, fontSize: type.heading, color: colors.ink },
  body: { fontFamily: fonts.body, fontSize: type.body, lineHeight: 24, color: colors.ink },
  hint: { fontFamily: fonts.body, fontSize: type.small, lineHeight: 20, color: colors.muted },
  ok: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink }, // teal is reserved for live states
  error: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
});
