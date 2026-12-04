import { useRef, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { ForgotPasswordRequestSchema } from "@qm/shared";
import { API_BASE_URL } from "../src/auth/AuthContext";
import { layout } from "../src/ui/layout";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";

export default function ForgotPasswordScreen() {
  const [email, setEmail] = useState("");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  useDocumentTitle("Forgot Password");

  // Enter (onSubmitEditing) bypasses the disabled button, so guard against double submits.
  const inFlight = useRef(false);

  async function handleSubmit() {
    if (inFlight.current) return;
    setStatusMessage(null);
    const parsed = ForgotPasswordRequestSchema.safeParse({ email });
    if (!parsed.success) {
      setStatusMessage("Please enter a valid email address.");
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    try {
      await fetch(`${API_BASE_URL}/auth/forgot-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      setStatusMessage(
        "If an account exists for that email, a reset link has been sent.",
      );
    } catch {
      setStatusMessage("Unable to reach server. Please try again.");
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <View style={[styles.container, layout.formColumn]}>
      <Text style={styles.title} accessibilityRole="header">
        Forgot Password
      </Text>
      {statusMessage ? (
        <Text style={styles.status} accessibilityLiveRegion="polite">
          {statusMessage}
        </Text>
      ) : null}

      <TextInput
        style={styles.input}
        placeholder="Email"
        accessibilityLabel="Email"
        autoComplete="email"
        returnKeyType="send"
        onSubmitEditing={handleSubmit}
        autoCapitalize="none"
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
      />

      <Pressable
        style={styles.primaryBtn}
        onPress={handleSubmit}
        disabled={submitting}
        accessibilityRole="button"
      >
        <Text style={styles.primaryBtnText}>
          {submitting ? "Sending..." : "Send Reset Link"}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 24, justifyContent: "center", backgroundColor: "#fff" },
  title: { fontSize: 24, fontWeight: "700", marginBottom: 16, color: "#0f172a" },
  status: { color: "#0f172a", marginBottom: 12 },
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
  },
  primaryBtnText: { color: "#fff", fontSize: 16, fontWeight: "600" },
});
