import { useRef, useState } from "react";
import { Link, useRouter } from "expo-router";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { AuthResponseSchema, LoginRequestSchema } from "@qm/shared";
import { API_BASE_URL, useAuth } from "../src/auth/AuthContext";
import { layout } from "../src/ui/layout";
import { goHomeAfterAuth } from "../src/auth/goHomeAfterAuth";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";

export default function LoginScreen() {
  const router = useRouter();
  const { signIn } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  useDocumentTitle("Sign In");

  // Enter (onSubmitEditing) bypasses the disabled button, so guard against double submits.
  const inFlight = useRef(false);

  async function handleSubmit() {
    if (inFlight.current) return;
    setError(null);
    const parsed = LoginRequestSchema.safeParse({ email, password });
    if (!parsed.success) {
      setError("Please enter a valid email and password.");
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
        setError("Invalid email or password.");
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
        Sign In
      </Text>
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}

      <TextInput
        style={styles.input}
        placeholder="Email"
        accessibilityLabel="Email"
        autoCapitalize="none"
        autoComplete="email"
        returnKeyType="go"
        onSubmitEditing={handleSubmit}
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
      />
      <TextInput
        style={styles.input}
        placeholder="Password"
        accessibilityLabel="Password"
        autoComplete="current-password"
        returnKeyType="go"
        onSubmitEditing={handleSubmit}
        secureTextEntry
        value={password}
        onChangeText={setPassword}
      />

      <Pressable
        style={styles.primaryBtn}
        onPress={handleSubmit}
        disabled={submitting}
        accessibilityRole="button"
      >
        <Text style={styles.primaryBtnText}>
          {submitting ? "Signing In..." : "Sign In"}
        </Text>
      </Pressable>

      <Link href="/forgot-password" style={styles.link}>
        Forgot Password?
      </Link>

      {Platform.OS === "web" ? (
        <Text style={styles.note}>
          For your security, refreshing the page signs you out.
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 24, justifyContent: "center", backgroundColor: "#fff" },
  title: { fontSize: 24, fontWeight: "700", marginBottom: 16, color: "#0f172a" },
  error: { color: "#dc2626", marginBottom: 12 },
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
  link: { color: "#2563eb", marginTop: 16, textAlign: "center" },
  note: { color: "#475569", fontSize: 13, marginTop: 16, textAlign: "center" },
});
