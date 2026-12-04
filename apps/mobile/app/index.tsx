import { useState } from "react";
import { Link } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../src/auth/AuthContext";
import { getTabsForRole, type HomeTab } from "../src/auth/roles";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { QueueUserView } from "../src/queue/QueueUserView";
import { OperatorQueueView } from "../src/queue/OperatorQueueView";
import { InsightsView } from "../src/insights/InsightsView";
import { ProfileView } from "../src/profile/ProfileView";

export default function HomeScreen() {
  const { user, signOut } = useAuth();
  const [activeTab, setActiveTab] = useState<HomeTab>("Queue");
  useDocumentTitle(user ? activeTab : null);

  if (!user) {
    return (
      <View style={styles.container}>
        <Text style={styles.title} accessibilityRole="header">
          Queue Manager
        </Text>
        <Text style={styles.subtitle}>
          Digital Queue &amp; Appointment Platform
        </Text>

        <Link href="/login" asChild>
          <Pressable style={styles.primaryBtn} accessibilityRole="button">
            <Text style={styles.primaryBtnText}>Sign In</Text>
          </Pressable>
        </Link>

        <Link href="/register" asChild>
          <Pressable style={styles.secondaryBtn} accessibilityRole="button">
            <Text style={styles.secondaryBtnText}>Create Account</Text>
          </Pressable>
        </Link>
      </View>
    );
  }

  const tabs = getTabsForRole(user.role);

  return (
    <View style={[styles.container, styles.signedIn]}>
      <Text style={styles.title} accessibilityRole="header">
        {activeTab}
      </Text>
      <Text style={styles.subtitle}>
        Signed in as {user.name} ({user.role})
      </Text>

      <View style={styles.tabRow} accessibilityRole="tablist">
        {tabs.map((tab) => (
          <Pressable
            key={tab}
            style={[
              styles.tabBtn,
              activeTab === tab && styles.tabBtnActive,
            ]}
            onPress={() => setActiveTab(tab)}
            accessibilityRole="tab"
            aria-selected={activeTab === tab}
          >
            <Text
              style={[
                styles.tabText,
                activeTab === tab && styles.tabTextActive,
              ]}
            >
              {tab}
            </Text>
          </Pressable>
        ))}
      </View>

      {activeTab === "Queue" && user.role === "USER" ? (
        <View style={styles.content}>
          <QueueUserView />
        </View>
      ) : null}

      {activeTab === "Queue" &&
      (user.role === "OPERATOR" || user.role === "SERVICE_PROVIDER") ? (
        <View style={styles.content}>
          <OperatorQueueView />
        </View>
      ) : null}

      {activeTab === "Profile" ? (
        <View style={styles.content}>
          <ProfileView />
        </View>
      ) : null}

      {activeTab === "Insights" && user.role === "SERVICE_PROVIDER" ? (
        <View style={styles.content}>
          <InsightsView />
        </View>
      ) : null}

      <Pressable
        style={styles.secondaryBtn}
        onPress={signOut}
        accessibilityRole="button"
      >
        <Text style={styles.secondaryBtnText}>Sign Out</Text>
      </Pressable>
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
  // Signed-in content is taller than short screens; centring would push its top
  // (the screen title) above the viewport where it can't be scrolled to (QM-49).
  signedIn: {
    justifyContent: "flex-start",
  },
  title: {
    fontSize: 28,
    fontWeight: "700",
    marginBottom: 8,
    color: "#0f172a",
  },
  subtitle: {
    fontSize: 15,
    color: "#475569",
    marginBottom: 24,
    textAlign: "center",
  },
  primaryBtn: {
    minHeight: 48,
    minWidth: 220,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0f172a",
    borderRadius: 10,
    marginBottom: 12,
    paddingHorizontal: 20,
  },
  primaryBtnText: {
    color: "#ffffff",
    fontSize: 16,
    fontWeight: "600",
  },
  secondaryBtn: {
    minHeight: 48,
    minWidth: 220,
    alignItems: "center",
    justifyContent: "center",
    borderColor: "#cbd5e1",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 20,
    marginTop: 8,
  },
  secondaryBtnText: {
    color: "#0f172a",
    fontSize: 16,
    fontWeight: "600",
  },
  tabRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 24,
  },
  tabBtn: {
    minHeight: 44,
    paddingHorizontal: 16,
    justifyContent: "center",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#cbd5e1",
  },
  tabBtnActive: {
    backgroundColor: "#0f172a",
    borderColor: "#0f172a",
  },
  tabText: {
    color: "#0f172a",
    fontWeight: "600",
  },
  tabTextActive: {
    color: "#ffffff",
  },
  content: {
    width: "100%",
    maxHeight: 420,
    marginBottom: 16,
  },
});
