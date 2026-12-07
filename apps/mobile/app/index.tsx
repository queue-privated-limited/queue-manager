import { useState } from "react";
import { Link } from "expo-router";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from "react-native";
import type { Role } from "@qm/shared";
import { useAuth } from "../src/auth/AuthContext";
import { getTabsForRole, type HomeTab } from "../src/auth/roles";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { Button, Screen } from "../src/ui/components";
import { colors, fonts, radius, space, type } from "../src/ui/theme";
import { QueueUserView } from "../src/queue/QueueUserView";
import { OperatorQueueView } from "../src/queue/OperatorQueueView";
import { ClinicView } from "../src/clinic/ClinicView";
import { InsightsView } from "../src/insights/InsightsView";
import { ProfileView } from "../src/profile/ProfileView";

const ROLE_NAMES: Record<Role, string> = {
  USER: "Visitor",
  OPERATOR: "Front desk",
  SERVICE_PROVIDER: "Provider",
};

export default function HomeScreen() {
  const { user, signOut, restoring, sessionEnded } = useAuth();
  const [activeTab, setActiveTab] = useState<HomeTab>("Queue");
  useDocumentTitle(user ? activeTab : null);

  if (restoring) {
    // Resuming a saved session (QM-60): don't flash the welcome screen at signed-in users.
    return (
      <Screen style={styles.welcome}>
        <ActivityIndicator size="large" color={colors.ink} />
        <Text style={styles.welcomeLead} accessibilityLiveRegion="polite">
          Signing you in...
        </Text>
      </Screen>
    );
  }

  if (!user) {
    return (
      <Screen style={styles.welcome}>
        <Image
          source={require("../assets/icon.png")}
          style={styles.mark}
          accessibilityIgnoresInvertColors
          accessible={false}
        />
        <Text style={styles.welcomeTitle} accessibilityRole="header">
          Queue Manager
        </Text>
        <Text style={styles.welcomeLead}>
          Join a queue from your phone and see your place in line, live.
        </Text>
        {sessionEnded ? (
          <Text style={styles.welcomeLead} accessibilityRole="alert">
            Your session ended. Sign in again to continue.
          </Text>
        ) : null}
        <View style={styles.welcomeActions}>
          {/* Link asChild merges styles onto the DOM element on web; pass a flat object, not an array. */}
          <Link href="/login" asChild>
            <Pressable style={StyleSheet.flatten([styles.linkButton, styles.linkPrimary])} accessibilityRole="link">
              <Text style={[styles.linkLabel, styles.linkPrimaryLabel]}>Sign in</Text>
            </Pressable>
          </Link>
          <Link href="/register" asChild>
            <Pressable style={StyleSheet.flatten([styles.linkButton, styles.linkSecondary])} accessibilityRole="link">
              <Text style={styles.linkLabel}>Create account</Text>
            </Pressable>
          </Link>
        </View>
      </Screen>
    );
  }

  const tabs = getTabsForRole(user.role);
  const isStaff = user.role === "OPERATOR" || user.role === "SERVICE_PROVIDER";

  return (
    <Screen wide={isStaff && activeTab !== "Profile"}>
      <View style={styles.header}>
        <Text style={styles.title} accessibilityRole="header">
          {activeTab}
        </Text>
        <Text style={styles.who}>
          {user.name}, {ROLE_NAMES[user.role].toLowerCase()}
        </Text>
      </View>

      <View style={styles.tabs} accessibilityRole="tablist">
        {tabs.map((tab) => {
          const selected = activeTab === tab;
          return (
            <Pressable
              key={tab}
              style={[styles.tab, selected && styles.tabSelected]}
              onPress={() => setActiveTab(tab)}
              accessibilityRole="tab"
              aria-selected={selected}
            >
              <Text style={[styles.tabLabel, selected && styles.tabLabelSelected]}>{tab}</Text>
            </Pressable>
          );
        })}
      </View>

      {activeTab === "Queue" && user.role === "USER" ? <QueueUserView /> : null}
      {activeTab === "Queue" && (user.role === "OPERATOR" || user.role === "SERVICE_PROVIDER") ? (
        <OperatorQueueView onSetUpClinic={() => setActiveTab("Clinic")} />
      ) : null}
      {activeTab === "Clinic" && user.role === "SERVICE_PROVIDER" ? <ClinicView /> : null}
      {activeTab === "Insights" && user.role === "SERVICE_PROVIDER" ? <InsightsView /> : null}
      {activeTab === "Profile" ? <ProfileView /> : null}

      <Button label="Sign out" variant="secondary" onPress={signOut} style={styles.signOut} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  welcome: { justifyContent: "center", alignItems: "center", gap: space.l },
  mark: { width: 88, height: 88, borderRadius: 20 },
  welcomeTitle: { fontFamily: fonts.semibold, fontSize: type.heading, color: colors.ink },
  welcomeLead: {
    fontFamily: fonts.body,
    fontSize: type.body,
    lineHeight: 24,
    color: colors.muted,
    textAlign: "center",
    maxWidth: 320,
  },
  welcomeActions: { width: "100%", maxWidth: 320, gap: space.m, marginTop: space.s },
  linkButton: {
    minHeight: 48,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.xl,
  },
  linkPrimary: { backgroundColor: colors.ink },
  linkSecondary: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  linkLabel: { fontFamily: fonts.semibold, fontSize: type.body, color: colors.ink },
  linkPrimaryLabel: { color: colors.onInk },
  header: { gap: 2 },
  title: { fontFamily: fonts.semibold, fontSize: type.heading, color: colors.ink },
  who: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  tabs: {
    flexDirection: "row",
    backgroundColor: colors.neutralWash,
    borderRadius: radius.control + 2,
    padding: 3,
    alignSelf: "flex-start",
  },
  tab: { minHeight: 44, paddingHorizontal: space.l, justifyContent: "center", borderRadius: radius.control },
  tabSelected: { backgroundColor: colors.surface },
  tabLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.muted },
  tabLabelSelected: { fontFamily: fonts.semibold, color: colors.ink },
  signOut: { alignSelf: "flex-start", marginTop: space.xl },
});
