import { useState } from "react";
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

export default function RegisterScreen() {
  const router = useRouter();
  const { signIn } = useAuth();
  const [role, setRole] = useState<SelfRegisterRole>("USER");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit() {
    setError(null);
    const parsed = RegisterRequestSchema.safeParse({
      name,
      email,
      password,
      role,
      ...(role === "SERVICE_PROVIDER" ? { organizationName } : {}),
    });

    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Please check your details.");
      return;
    }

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
      router.replace("/");
    } catch {
      setError("Unable to reach server. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title} accessibilityRole="header">
        Create Account
      </Text>
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}

      <View style={styles.roleRow}>
        {(["USER", "SERVICE_PROVIDER"] as const).map((option) => (
          <Pressable
            key={option}
            style={[styles.roleBtn, role === option && styles.roleBtnActive]}
            onPress={() => setRole(option)}
            accessibilityRole="button"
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
        value={name}
        onChangeText={setName}
      />
      <TextInput
        style={styles.input}
        placeholder="Email"
        autoCapitalize="none"
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
      />
      <TextInput
        style={styles.input}
        placeholder="Password (min 8 chars)"
        secureTextEntry
        value={password}
        onChangeText={setPassword}
      />
      {role === "SERVICE_PROVIDER" ? (
        <TextInput
          style={styles.input}
          placeholder="Clinic / Organization Name"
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
