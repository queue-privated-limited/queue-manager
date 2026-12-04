import { StyleSheet, Text } from "react-native";
import type { QueueLiveSyncStatus } from "./useQueueLiveSync";

/** Shown only while the live stream has dropped and the queue is refreshed by polling. */
export function LiveSyncBanner({ status }: { status: QueueLiveSyncStatus }) {
  if (status !== "reconnecting") return null;
  return (
    <Text style={styles.banner} accessibilityRole="alert" accessibilityLiveRegion="polite">
      Reconnecting… the queue still refreshes every few seconds.
    </Text>
  );
}

const styles = StyleSheet.create({
  banner: {
    backgroundColor: "#fef3c7",
    color: "#78350f",
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginBottom: 12,
    fontSize: 13,
  },
});
