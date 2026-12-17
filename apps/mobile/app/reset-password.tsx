import { useRef, useState, type ComponentRef } from "react";
import { Link, useLocalSearchParams } from "expo-router";
import { Platform, StyleSheet, Text, TextInput, View } from "react-native";
import { publicApi } from "../src/api/useApi";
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
import { RevealFirstError } from "../src/ui/RevealFirstError";
import { NO_CONNECTION_MESSAGE, useFormSubmission } from "../src/ui/useFormSubmission";
import { colors, fonts, space, type } from "../src/ui/theme";

/** Error keys top to bottom as the form shows them; the form error sits right above the button (QM-96). */
const ERROR_ORDER = ["password", "confirm", "form"] as const satisfies ReadonlyArray<keyof ResetErrors>;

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
  const form = useFormSubmission(ERROR_ORDER);
  const { errors, failure, refs } = form;
  // Offer "Request a new link" only when the link itself is the problem.
  const [linkUnusable, setLinkUnusable] = useState(false);
  const [done, setDone] = useState(false);
  useDocumentTitle(copy.title);

  const confirmRef = useRef<ComponentRef<typeof TextInput>>(null);

  function handleSubmit() {
    return form.submit({
      check: () => {
        const invalid = validateNewPassword(token, password, confirm);
        setLinkUnusable(Boolean(invalid.form));
        // validateNewPassword refused a missing token.
        return Object.keys(invalid).length > 0 ? { ok: false, errors: invalid } : { ok: true, input: { token: token ?? "", newPassword: password } };
      },
      send: (body) => publicApi.auth.resetPassword(body),
      refused: (res) => {
        setLinkUnusable(res.code === "INVALID_RESET_TOKEN");
        return { form: resetPasswordError(res.status, res.code ?? undefined, invite) };
      },
      succeeded: () => {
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
      },
      offline: () => ({ form: NO_CONNECTION_MESSAGE }),
    });
  }

  return (
    <Screen style={styles.screen}>
      <RevealFirstError failure={failure} target={form.revealTarget} />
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
            <TextField
              containerRef={refs.password}
              errorKey={failure}
              label={copy.passwordLabel}
              hint="At least 8 characters, and not a common password"
              value={password}
              onChangeText={(v) => {
                setPassword(v);
                form.clearError("password");
              }}
              error={errors.password}
              secureTextEntry
              autoComplete="new-password"
              returnKeyType="next"
              onSubmitEditing={() => confirmRef.current?.focus()}
            />
            <TextField
              ref={confirmRef}
              containerRef={refs.confirm}
              errorKey={failure}
              label={copy.confirmLabel}
              value={confirm}
              onChangeText={(v) => {
                setConfirm(v);
                form.clearError("confirm");
              }}
              error={errors.confirm}
              secureTextEntry
              autoComplete="new-password"
              returnKeyType="go"
              onSubmitEditing={() => void handleSubmit()}
            />
            {errors.form ? (
              // Next to the button the person just tapped (QM-96). Keyed by the failed submit, so
              // the same message after another tap is announced again.
              <View key={failure} ref={refs.form} style={styles.formErrorBox}>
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
            <Button
              label={copy.submit}
              loadingLabel="Saving..."
              loading={form.submitting}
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
