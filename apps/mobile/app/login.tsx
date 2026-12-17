import { useRef, useState, type ComponentRef } from "react";
import { Link, useRouter } from "expo-router";
import { Platform, StyleSheet, Text, TextInput, View } from "react-native";
import { LoginRequestSchema } from "@qm/shared";
import { publicApi } from "../src/api/useApi";
import { useAuth } from "../src/auth/AuthContext";
import { CheckEmail } from "../src/auth/CheckEmail";
import { goHomeAfterAuth } from "../src/auth/goHomeAfterAuth";
import { EMAIL_NOT_VERIFIED, loginErrorMessage } from "../src/auth/verifyEmail";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { Button, Screen, TextField } from "../src/ui/components";
import { RevealFirstError } from "../src/ui/RevealFirstError";
import { checkWith, NO_CONNECTION_MESSAGE, useFormSubmission } from "../src/ui/useFormSubmission";
import { layout } from "../src/ui/layout";
import { colors, fonts, space, type } from "../src/ui/theme";

/** Error keys top to bottom as the form shows them; the form error sits right above the button (QM-96). */
const ERROR_ORDER = ["email", "password", "_form"] as const;

export default function LoginScreen() {
  const router = useRouter();
  const { signIn } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const form = useFormSubmission(ERROR_ORDER);
  const { errors, failure, refs } = form;
  // QM-112: the sign-up behind this email and password is waiting for its confirmation link.
  const [unconfirmed, setUnconfirmed] = useState<{ email: string; password: string } | null>(null);
  useDocumentTitle(unconfirmed ? "Check your email" : "Sign in");

  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);

  function handleSubmit() {
    return form.submit({
      check: () =>
        checkWith(LoginRequestSchema, { email, password }, (byField) => ({
          ...(byField.email ? { email: "Enter the email you signed up with." } : {}),
          ...(byField.password ? { password: "Enter your password." } : {}),
        })),
      send: (body) => publicApi.auth.login(body),
      refused: (res, body) => {
        if (res.status === 403 && res.code === EMAIL_NOT_VERIFIED) {
          setUnconfirmed({ email: body.email, password: body.password });
          return;
        }
        return { _form: loginErrorMessage(res.status) };
      },
      succeeded: async (res) => {
        await signIn(res.data);
        goHomeAfterAuth(router);
      },
      offline: () => ({ _form: NO_CONNECTION_MESSAGE }),
    });
  }

  if (unconfirmed) {
    return (
      <Screen style={styles.screen}>
        <View style={layout.formColumn}>
          <CheckEmail email={unconfirmed.email} password={unconfirmed.password} fromSignIn onBack={() => setUnconfirmed(null)} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen style={styles.screen}>
      <RevealFirstError failure={failure} target={form.revealTarget} />
      <View style={[layout.formColumn, styles.form]}>
        <Text style={styles.title} accessibilityRole="header">
          Sign in
        </Text>
        <TextField
          containerRef={refs.email}
          errorKey={failure}
          label="Email"
          value={email}
          onChangeText={(v) => {
            setEmail(v);
            form.clearError("email");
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
          containerRef={refs.password}
          errorKey={failure}
          label="Password"
          value={password}
          onChangeText={(v) => {
            setPassword(v);
            form.clearError("password");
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
          <View key={failure} ref={refs._form}>
            <Text style={styles.formError} accessibilityRole="alert" accessibilityLiveRegion="polite">
              {errors._form}
            </Text>
          </View>
        ) : null}
        <Button label="Sign in" loadingLabel="Signing in..." loading={form.submitting} onPress={handleSubmit} />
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
