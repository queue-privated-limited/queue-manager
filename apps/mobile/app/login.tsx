import { useRef, useState, type ComponentRef } from "react";
import { Link, useRouter } from "expo-router";
import { Platform, StyleSheet, Text, TextInput, View } from "react-native";
import { AuthResponseSchema, LoginRequestSchema } from "@qm/shared";
import { apiFetch } from "../src/api/client";
import { API_BASE_URL, useAuth } from "../src/auth/AuthContext";
import { goHomeAfterAuth } from "../src/auth/goHomeAfterAuth";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { Button, Screen, TextField } from "../src/ui/components";
import { fieldErrors } from "../src/ui/fieldErrors";
import { firstShownError, withoutFieldError } from "../src/ui/formErrors";
import { RevealFirstError } from "../src/ui/RevealFirstError";
import { layout } from "../src/ui/layout";
import { colors, fonts, space, type } from "../src/ui/theme";

/** Error keys top to bottom as the form shows them; the form error sits right above the button (QM-96). */
const ERROR_ORDER = ["email", "password", "_form"] as const;
type ErrorKey = (typeof ERROR_ORDER)[number];

export default function LoginScreen() {
  const router = useRouter();
  const { signIn } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  // Counts failed submits: each one scrolls its first error into view and announces it (QM-96).
  const [failure, setFailure] = useState(0);
  useDocumentTitle("Sign in");

  // Enter (onSubmitEditing) bypasses the disabled button, so guard against double submits.
  const inFlight = useRef(false);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);
  // Each error's block: the whole field (label, input and error), or the form error above the button.
  const errorRefs = {
    email: useRef<ComponentRef<typeof View>>(null),
    password: useRef<ComponentRef<typeof View>>(null),
    _form: useRef<ComponentRef<typeof View>>(null),
  } satisfies Record<ErrorKey, unknown>;

  function fail(next: Record<string, string>) {
    setErrors(next);
    setFailure((n) => n + 1);
  }

  async function handleSubmit() {
    if (inFlight.current) return;
    setErrors({});
    const parsed = LoginRequestSchema.safeParse({ email, password });
    if (!parsed.success) {
      const byField = fieldErrors(parsed.error.issues);
      fail({
        ...(byField.email ? { email: "Enter the email you signed up with." } : {}),
        ...(byField.password ? { password: "Enter your password." } : {}),
      });
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const data: unknown = await res.json();
      if (!res.ok) {
        fail({
          _form:
            res.status === 429
              ? "Too many attempts. Wait a few minutes, then try again."
              : "That email and password don't match. Check them and try again.",
        });
        return;
      }
      await signIn(AuthResponseSchema.parse(data));
      goHomeAfterAuth(router);
    } catch {
      fail({ _form: "No connection. Check your internet and try again." });
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Screen style={styles.screen}>
      <RevealFirstError
        failure={failure}
        target={() => {
          const key = firstShownError(errors, ERROR_ORDER);
          return key ? { node: errorRefs[key].current, message: errors[key] ?? "" } : null;
        }}
      />
      <View style={[layout.formColumn, styles.form]}>
        <Text style={styles.title} accessibilityRole="header">
          Sign in
        </Text>
        <TextField
          containerRef={errorRefs.email}
          errorKey={failure}
          label="Email"
          value={email}
          onChangeText={(v) => {
            setEmail(v);
            setErrors((e) => withoutFieldError(e, "email"));
          }}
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
          containerRef={errorRefs.password}
          errorKey={failure}
          label="Password"
          value={password}
          onChangeText={(v) => {
            setPassword(v);
            setErrors((e) => withoutFieldError(e, "password"));
          }}
          error={errors.password}
          secureTextEntry
          autoComplete="current-password"
          returnKeyType="go"
          onSubmitEditing={handleSubmit}
        />
        {errors._form ? (
          // Next to the button the person just tapped (QM-96). Keyed by the failed submit, so
          // the same message after another tap is announced again.
          <View key={failure} ref={errorRefs._form}>
            <Text style={styles.formError} accessibilityRole="alert" accessibilityLiveRegion="polite">
              {errors._form}
            </Text>
          </View>
        ) : null}
        <Button label="Sign in" loadingLabel="Signing in..." loading={submitting} onPress={handleSubmit} />
        <Link href="/forgot-password" style={styles.link}>
          Forgot your password?
        </Link>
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
});
