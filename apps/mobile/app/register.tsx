import { useRef, useState, type ComponentRef } from "react";
import { Link } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { CLINIC_REVIEW_NOTICE, RegisterRequestSchema, type SelfRegisterRole } from "@qm/shared";
import { apiFetch } from "../src/api/client";
import { API_BASE_URL } from "../src/auth/AuthContext";
import { CheckEmail } from "../src/auth/CheckEmail";
import { registerErrorMessage } from "../src/auth/registerError";
import { readRefusal } from "../src/api/qmApi";
import { newPasswordMessage } from "../src/auth/resetPassword";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { Button, Screen, TextField } from "../src/ui/components";
import { fieldErrors } from "../src/ui/fieldErrors";
import { firstShownError, withoutFieldError } from "../src/ui/formErrors";
import { RevealFirstError } from "../src/ui/RevealFirstError";
import { layout } from "../src/ui/layout";
import { colors, fonts, radius, space, type } from "../src/ui/theme";

const ROLE_OPTIONS: Array<{ value: SelfRegisterRole; label: string; hint: string }> = [
  { value: "USER", label: "I'm visiting", hint: "Join queues and get turn alerts" },
  { value: "SERVICE_PROVIDER", label: "I run a clinic or counter", hint: "Manage queues and staff" },
];

/** Error keys top to bottom as the form shows them; the form error sits right above the button (QM-96). */
const ERROR_ORDER = ["name", "email", "phone", "password", "organizationName", "_form"] as const;
type ErrorKey = (typeof ERROR_ORDER)[number];

export default function RegisterScreen() {
  const [role, setRole] = useState<SelfRegisterRole>("USER");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  // Counts failed submits: each one scrolls its first error into view and announces it (QM-96).
  const [failure, setFailure] = useState(0);
  // QM-112: sign-up creates no account until the emailed link is used; show "check your email".
  const [sent, setSent] = useState<{ email: string; password: string } | null>(null);
  useDocumentTitle(sent ? "Check your email" : "Create account");

  // Each error's block: the whole field (label, input and error), or the form error above the button.
  const refs = {
    name: useRef<ComponentRef<typeof View>>(null),
    email: useRef<ComponentRef<typeof View>>(null),
    phone: useRef<ComponentRef<typeof View>>(null),
    password: useRef<ComponentRef<typeof View>>(null),
    organizationName: useRef<ComponentRef<typeof View>>(null),
    _form: useRef<ComponentRef<typeof View>>(null),
  } satisfies Record<ErrorKey, unknown>;

  function fail(next: Record<string, string>) {
    setErrors(next);
    setFailure((n) => n + 1);
  }

  // Enter (onSubmitEditing) bypasses the disabled button, so guard against double submits.
  const inFlight = useRef(false);

  async function handleSubmit() {
    if (inFlight.current) return;
    setErrors({});
    const parsed = RegisterRequestSchema.safeParse({
      name,
      email,
      password,
      role,
      ...(role === "USER" && phone.trim() ? { phone } : {}),
      ...(role === "SERVICE_PROVIDER" ? { organizationName } : {}),
    });
    if (!parsed.success) {
      // Show app copy, not raw schema messages (the phone message is already written for users).
      const byField = fieldErrors(parsed.error.issues);
      fail({
        ...(byField.name ? { name: "Enter your full name (at least 2 characters)." } : {}),
        ...(byField.email ? { email: "Enter a valid email address, like name@example.com." } : {}),
        ...(byField.phone ? { phone: byField.phone } : {}),
        ...(byField.password ? { password: newPasswordMessage(parsed.error.issues.filter((i) => i.path[0] === "password")) } : {}),
        ...(byField.organizationName ? { organizationName: "Enter your clinic or organization name." } : {}),
      });
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      if (!res.ok) {
        // Read before any JSON parse of a success body: a proxy's error page isn't JSON, and
        // that must not be reported as "No connection".
        fail({ _form: registerErrorMessage(res.status, (await readRefusal(res)).code ?? undefined) });
        return;
      }
      setSent({ email: parsed.data.email, password: parsed.data.password });
    } catch {
      fail({ _form: "No connection. Check your internet and try again." });
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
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
      <RevealFirstError
        failure={failure}
        target={() => {
          const key = firstShownError(errors, ERROR_ORDER);
          return key ? { node: refs[key].current, message: errors[key] ?? "" } : null;
        }}
      />
      <View style={[layout.formColumn, styles.form]}>
        <Text style={styles.title} accessibilityRole="header">
          Create account
        </Text>

        <View style={styles.roles} accessibilityRole="radiogroup" accessibilityLabel="Account type">
          {ROLE_OPTIONS.map((option) => {
            const selected = role === option.value;
            return (
              <Pressable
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
              </Pressable>
            );
          })}
        </View>

        <TextField containerRef={refs.name} errorKey={failure} label="Full name" value={name} onChangeText={(v) => {
          setName(v);
          setErrors((e) => withoutFieldError(e, "name"));
        }} error={errors.name} autoComplete="name" onSubmitEditing={handleSubmit} />
        <TextField
          containerRef={refs.email} errorKey={failure}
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
          onSubmitEditing={handleSubmit}
        />
        {role === "USER" ? (
          <TextField
            containerRef={refs.phone} errorKey={failure}
            label="Phone number"
            hint="For turn alerts by SMS or WhatsApp. Indian numbers don't need +91."
            value={phone}
            onChangeText={(v) => {
              setPhone(v);
              setErrors((e) => withoutFieldError(e, "phone"));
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
            setErrors((e) => withoutFieldError(e, "password"));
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
              setErrors((e) => withoutFieldError(e, "organizationName"));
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
        <Button label="Create account" loadingLabel="Creating account..." loading={submitting} onPress={handleSubmit} />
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
