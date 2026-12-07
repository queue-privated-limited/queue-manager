import { useSyncExternalStore } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { colors, fonts, space, type } from "../ui/theme";
import { serverWake } from "./client";

export const SERVER_WAKE_MESSAGE = "Waking up the server. This can take up to a minute.";

/**
 * Shown on every screen while a request has been waiting for several seconds (QM-70), so a cold
 * start reads as "starting up" instead of a frozen spinner.
 */
export function ServerWakeBanner() {
  const waking = useSyncExternalStore(serverWake.subscribe, serverWake.isWaking, serverWake.isWaking);
  if (!waking) return null;
  return (
    <View style={styles.banner} accessibilityRole="alert" accessibilityLiveRegion="polite" aria-live="polite">
      <ActivityIndicator size="small" color={colors.ink} />
      <Text style={styles.text}>{SERVER_WAKE_MESSAGE}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.s,
    backgroundColor: colors.amberWash,
    paddingVertical: space.m,
    paddingHorizontal: space.l,
  },
  // ink on amberWash is well above 4.5:1.
  text: { flexShrink: 1, fontFamily: fonts.medium, fontSize: type.small, lineHeight: 20, color: colors.ink },
});
