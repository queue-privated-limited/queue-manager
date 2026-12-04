import { useRef, useState, type ComponentRef } from "react";
import { Link, useRouter } from "expo-router";
import { Platform, StyleSheet, Text, TextInput, View } from "react-native";
import { AuthResponseSchema, LoginRequestSchema } from "@qm/shared";
import { API_BASE_URL, useAuth } from "../src/auth/AuthContext";
import { goHomeAfterAuth } from "../src/auth/goHomeAfterAuth";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { Button, Screen, TextField } from "../src/ui/components";
import { fieldErrors } from "../src/ui/fieldErrors";
import { layout } from "../src/ui/layout";
import { colors, fonts, space, type } from "../src/ui/theme";

export default function LoginScreen() {
  const router = useRouter();
  const { signIn } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  useDocumentTitle("Sign in");

  // Enter (onSubmitEditing) bypasses the disabled button, so guard against double submits.
  const inFlight = useRef(false);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);

  async function handleSubmit() {
    if (inFlight.current) return;
    setErrors({});
    const parsed = LoginRequestSchema.safeParse({ email, password });
    if (!parsed.success) {
      const byField = fieldErrors(parsed.error.issues);
      setErrors({
        ...(byField.email ? { email: "Enter the email you signed up with." } : {}),
        ...(byField.password ? { password: "Enter your password." } : {}),
      });
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE_URL}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const data: unknown = await res.json();
      if (!res.ok) {
        setErrors({
          _form:
            res.status === 429
              ? "Too many attempts. Wait a few minutes, then try again."
              : "That email and password don't match. Check them and try again.",
        });
        return;
      }
      signIn(AuthResponseSchema.parse(data));
      goHomeAfterAuth(router);
    } catch {
      setErrors({ _form: "No connection. Check your internet and try again." });
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Screen style={styles.screen}>
      <View style={[layout.formColumn, styles.form]}>
        <Text style={styles.title} accessibilityRole="header">
          Sign in
        </Text>
        {errors._form ? (
          <Text style={styles.formError} accessibilityRole="alert" accessibilityLiveRegion="polite">
            {errors._form}
          </Text>
        ) : null}
        <TextField
          label="Email"
          value={email}
          onChangeText={setEmail}
          error={errors.email}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          returnKeyType="next"
          // Web: Enter submits the form. Native: "Next" moves to the password field.
          onSubmitEditing={Platform.OS === "web" ? handleSubmit : () => passwordRef.current?.focus()}
        />
        <TextField
          ref={passwordRef}
          label="Password"
          value={password}
          onChangeText={setPassword}
          error={errors.password}
          secureTextEntry
          autoComplete="current-password"
          returnKeyType="go"
          onSubmitEditing={handleSubmit}
        />
        <Button label="Sign in" loadingLabel="Signing in..." loading={submitting} onPress={handleSubmit} />
        <Link href="/forgot-password" style={styles.link}>
          Forgot your password?
        </Link>
        {Platform.OS === "web" ? (
          <Text style={styles.note}>For your security, refreshing the page signs you out.</Text>
        ) : null}
        <Link href="/privacy" style={styles.link}>
          Privacy policy
        </Link>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { justifyContent: "center" },
  form: { gap: space.l },
  title: { fontFamily: fonts.semibold, fontSize: type.heading, color: colors.ink },
  formError: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
  // 20px line + 2 × 12px padding = 44px touch target.
  link: { fontFamily: fonts.medium, fontSize: type.small, lineHeight: 20, color: colors.ink, textDecorationLine: "underline", alignSelf: "center", paddingVertical: space.m, paddingHorizontal: space.s },
  note: { fontFamily: fonts.body, fontSize: type.caption, color: colors.muted, textAlign: "center" },
});
