import { useRef, useState } from "react";
import { useRouter } from "expo-router";
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  AuthResponseSchema,
  RegisterRequestSchema,
  type SelfRegisterRole,
} from "@qm/shared";
import { API_BASE_URL, useAuth } from "../src/auth/AuthContext";
import { layout } from "../src/ui/layout";
import { goHomeAfterAuth } from "../src/auth/goHomeAfterAuth";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";

export default function RegisterScreen() {
  const router = useRouter();
  const { signIn } = useAuth();
  const [role, setRole] = useState<SelfRegisterRole>("USER");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  useDocumentTitle("Create Account");

  // Enter (onSubmitEditing) bypasses the disabled button, so guard against double submits.
  const inFlight = useRef(false);

  async function handleSubmit() {
    if (inFlight.current) return;
    setError(null);
    const parsed = RegisterRequestSchema.safeParse({
      name,
      email,
      password,
      role,
      ...(role === "USER" && phone.trim() ? { phone } : {}),
      ...(role === "SERVICE_PROVIDER" ? { organizationName } : {}),
    });

    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Please check your details.");
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE_URL}/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const data: unknown = await res.json();
      if (!res.ok) {
        setError("Registration failed. Email may already be in use.");
        return;
      }
      const session = AuthResponseSchema.parse(data);
      signIn(session);
      goHomeAfterAuth(router);
    } catch {
      setError("Unable to reach server. Please try again.");
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <View style={[styles.container, layout.formColumn]}>
      <Text style={styles.title} accessibilityRole="header">
        Create Account
      </Text>
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}

      <View style={styles.roleRow} accessibilityRole="radiogroup" accessibilityLabel="Account type">
        {(["USER", "SERVICE_PROVIDER"] as const).map((option) => (
          <Pressable
            key={option}
            style={[styles.roleBtn, role === option && styles.roleBtnActive]}
            onPress={() => setRole(option)}
            accessibilityRole="radio"
            aria-checked={role === option}
          >
            <Text
              style={[
                styles.roleText,
                role === option && styles.roleTextActive,
              ]}
            >
              {option === "USER" ? "User / Patient" : "Service Provider"}
            </Text>
          </Pressable>
        ))}
      </View>

      <TextInput
        style={styles.input}
        placeholder="Full Name"
        accessibilityLabel="Full Name"
        autoComplete="name"
        onSubmitEditing={handleSubmit}
        value={name}
        onChangeText={setName}
      />
      <TextInput
        style={styles.input}
        placeholder="Email"
        accessibilityLabel="Email"
        autoComplete="email"
        onSubmitEditing={handleSubmit}
        autoCapitalize="none"
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
      />
      {role === "USER" ? (
        <TextInput
          style={styles.input}
          placeholder="Phone (e.g. 98765 43210)"
          accessibilityLabel="Phone number, for queue turn alerts"
          autoComplete="tel"
          keyboardType="phone-pad"
          onSubmitEditing={handleSubmit}
          value={phone}
          onChangeText={setPhone}
        />
      ) : null}
      <TextInput
        style={styles.input}
        placeholder="Password (min 8 chars)"
        accessibilityLabel="Password, minimum 8 characters"
        autoComplete="new-password"
        onSubmitEditing={handleSubmit}
        secureTextEntry
        value={password}
        onChangeText={setPassword}
      />
      {role === "SERVICE_PROVIDER" ? (
        <TextInput
          style={styles.input}
          placeholder="Clinic / Organization Name"
          accessibilityLabel="Clinic or Organization Name"
          onSubmitEditing={handleSubmit}
          value={organizationName}
          onChangeText={setOrganizationName}
        />
      ) : null}

      <Pressable
        style={styles.primaryBtn}
        onPress={handleSubmit}
        disabled={submitting}
        accessibilityRole="button"
      >
        <Text style={styles.primaryBtnText}>
          {submitting ? "Creating..." : "Create Account"}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 24, justifyContent: "center", backgroundColor: "#fff" },
  title: { fontSize: 24, fontWeight: "700", marginBottom: 16, color: "#0f172a" },
  error: { color: "#dc2626", marginBottom: 12 },
  roleRow: { flexDirection: "row", gap: 8, marginBottom: 16 },
  roleBtn: {
    flex: 1,
    minHeight: 44,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  roleBtnActive: { backgroundColor: "#0f172a", borderColor: "#0f172a" },
  roleText: { color: "#0f172a", fontWeight: "600", fontSize: 13 },
  roleTextActive: { color: "#fff" },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 8,
    paddingHorizontal: 12,
    marginBottom: 12,
  },
  primaryBtn: {
    minHeight: 48,
    backgroundColor: "#0f172a",
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  primaryBtnText: { color: "#fff", fontSize: 16, fontWeight: "600" },
});
