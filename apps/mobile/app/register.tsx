import { useState } from "react";
import { Link } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { CLINIC_REVIEW_NOTICE, RegisterRequestSchema, type SelfRegisterRole } from "@qm/shared";
import { publicApi } from "../src/api/useApi";
import { REGISTER_PHONE_HINT } from "../src/queue/alertCopy";
import { CheckEmail } from "../src/auth/CheckEmail";
import { registerErrorMessage } from "../src/auth/registerError";
import { newPasswordMessage } from "../src/auth/resetPassword";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { Button, FocusPressable, Screen, TextField } from "../src/ui/components";
import { RevealFirstError } from "../src/ui/RevealFirstError";
import { checkWith, NO_CONNECTION_MESSAGE, useFormSubmission } from "../src/ui/useFormSubmission";
import { layout } from "../src/ui/layout";
import { colors, fonts, radius, space, type } from "../src/ui/theme";

const ROLE_OPTIONS: Array<{ value: SelfRegisterRole; label: string; hint: string }> = [
  { value: "USER", label: "I'm visiting", hint: "Join queues and get turn alerts" },
  { value: "SERVICE_PROVIDER", label: "I run a clinic or counter", hint: "Manage queues and staff" },
];

/** Error keys top to bottom as the form shows them; the form error sits right above the button (QM-96). */
const ERROR_ORDER = ["name", "email", "phone", "password", "organizationName", "_form"] as const;

export default function RegisterScreen() {
  const [role, setRole] = useState<SelfRegisterRole>("USER");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const form = useFormSubmission(ERROR_ORDER);
  const { errors, failure, refs } = form;
  // QM-112: sign-up creates no account until the emailed link is used; show "check your email".
  const [sent, setSent] = useState<{ email: string; password: string } | null>(null);
  useDocumentTitle(sent ? "Check your email" : "Create account");

  function handleSubmit() {
    return form.submit({
      check: () =>
        checkWith(
          RegisterRequestSchema,
          {
            name,
            email,
            password,
            role,
            ...(role === "USER" && phone.trim() ? { phone } : {}),
            ...(role === "SERVICE_PROVIDER" ? { organizationName } : {}),
          },
          // Show app copy, not raw schema messages (the phone message is already written for users).
          (byField, issues) => ({
            ...(byField.name ? { name: "Enter your full name (at least 2 characters)." } : {}),
            ...(byField.email ? { email: "Enter a valid email address, like name@example.com." } : {}),
            ...(byField.phone ? { phone: byField.phone } : {}),
            ...(byField.password ? { password: newPasswordMessage(issues.filter((i) => i.path[0] === "password")) } : {}),
            ...(byField.organizationName ? { organizationName: "Enter your clinic or organization name." } : {}),
          }),
        ),
      send: (body) => publicApi.auth.register(body),
      refused: (res) => ({ _form: registerErrorMessage(res.status, res.code ?? undefined) }),
      succeeded: (_res, body) => {
        setSent({ email: body.email, password: body.password });
      },
      offline: () => ({ _form: NO_CONNECTION_MESSAGE }),
    });
  }

  if (sent) {
    return (
      <Screen style={styles.screen}>
        <View style={layout.formColumn}>
          <CheckEmail email={sent.email} password={sent.password} fromSignIn={false} onBack={() => setSent(null)} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <RevealFirstError failure={failure} target={form.revealTarget} />
      <View style={[layout.formColumn, styles.form]}>
        <Text style={styles.title} accessibilityRole="header">
          Create account
        </Text>

        <View style={styles.roles} accessibilityRole="radiogroup" accessibilityLabel="Account type">
          {ROLE_OPTIONS.map((option) => {
            const selected = role === option.value;
            return (
              <FocusPressable
                key={option.value}
                style={[styles.role, selected && styles.roleSelected]}
                onPress={() => setRole(option.value)}
                accessibilityRole="radio"
                aria-checked={selected}
                accessibilityLabel={option.label}
                accessibilityHint={option.hint}
              >
                <Text style={styles.roleLabel}>{option.label}</Text>
                <Text style={styles.roleHint}>{option.hint}</Text>
              </FocusPressable>
            );
          })}
        </View>

        <TextField containerRef={refs.name} errorKey={failure} label="Full name" value={name} onChangeText={(v) => {
          setName(v);
          form.clearError("name");
        }} error={errors.name} autoComplete="name" onSubmitEditing={handleSubmit} />
        <TextField
          containerRef={refs.email} errorKey={failure}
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
          onSubmitEditing={handleSubmit}
        />
        {role === "USER" ? (
          <TextField
            containerRef={refs.phone} errorKey={failure}
            label="Phone number"
            hint={REGISTER_PHONE_HINT}
            value={phone}
            onChangeText={(v) => {
              setPhone(v);
              form.clearError("phone");
            }}
            error={errors.phone}
            autoComplete="tel"
            keyboardType="phone-pad"
            onSubmitEditing={handleSubmit}
          />
        ) : null}
        <TextField
          containerRef={refs.password} errorKey={failure}
          label="Password"
          hint="At least 8 characters, and not a common password"
          value={password}
          onChangeText={(v) => {
            setPassword(v);
            form.clearError("password");
          }}
          error={errors.password}
          secureTextEntry
          autoComplete="new-password"
          onSubmitEditing={handleSubmit}
        />
        {role === "SERVICE_PROVIDER" ? (
          <TextField
            containerRef={refs.organizationName} errorKey={failure}
            label="Clinic or organization name"
            value={organizationName}
            onChangeText={(v) => {
              setOrganizationName(v);
              form.clearError("organizationName");
            }}
            error={errors.organizationName}
            onSubmitEditing={handleSubmit}
          />
        ) : null}
        {role === "SERVICE_PROVIDER" ? (
          // QM-81: new clinics are hidden from visitors until Queue Manager approves them.
          <Text style={styles.note}>
            {CLINIC_REVIEW_NOTICE} Until then you can set up locations, invite staff and use the desk.
          </Text>
        ) : null}

        {errors._form ? (
          // Next to the button the person just tapped (QM-96). Keyed by the failed submit, so
          // the same message after another tap is announced again.
          <View key={failure} ref={refs._form}>
            <Text style={styles.formError} accessibilityRole="alert" accessibilityLiveRegion="polite">
              {errors._form}
            </Text>
          </View>
        ) : null}
        <Button label="Create account" loadingLabel="Creating account..." loading={form.submitting} onPress={handleSubmit} />
        <Text style={styles.note}>
          By creating an account, you agree to how we handle your data as described in our{" "}
          <Link href="/privacy" style={styles.inlineLink}>
            privacy policy
          </Link>
          .
        </Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { justifyContent: "center" },
  form: { gap: space.l },
  title: { fontFamily: fonts.semibold, fontSize: type.heading, color: colors.ink },
  formError: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
  roles: { gap: space.s },
  role: {
    minHeight: 56,
    borderRadius: radius.row,
    borderWidth: 1,
    borderColor: colors.controlBorder,
    backgroundColor: colors.surface,
    paddingHorizontal: space.l,
    paddingVertical: space.m,
    gap: 2,
  },
  roleSelected: { borderColor: colors.ink, borderWidth: 2, paddingHorizontal: space.l - 1, paddingVertical: space.m - 1 },
  roleLabel: { fontFamily: fonts.semibold, fontSize: type.body, color: colors.ink },
  roleHint: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  note: { fontFamily: fonts.body, fontSize: type.small, lineHeight: 20, color: colors.muted, textAlign: "center" },
  inlineLink: { fontFamily: fonts.medium, color: colors.ink, textDecorationLine: "underline" },
});
