import { StyleSheet, Text, View } from "react-native";
import { RoleSchema } from "@qm/shared";

const SUPPORTED_ROLES = RoleSchema.options.join(" · ");

export default function HomeScreen() {
  return (
    <View style={styles.container}>
      <Text style={styles.title} accessibilityRole="header">
        Queue Manager
      </Text>
      <Text style={styles.subtitle}>Digital Queue &amp; Appointment Platform</Text>
      <Text style={styles.roles}>{SUPPORTED_ROLES}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    backgroundColor: "#ffffff",
  },
  title: {
    fontSize: 28,
    fontWeight: "700",
    marginBottom: 8,
    color: "#0f172a",
  },
  subtitle: {
    fontSize: 16,
    color: "#475569",
    marginBottom: 16,
  },
  roles: {
    fontSize: 12,
    color: "#64748b",
  },
});
