import { StyleSheet, Text } from "react-native";
import { type } from "../ui/theme";
import { showReconnectingBanner, type QueueLiveSyncStatus } from "./liveSync";

/**
 * Shown only while the live stream has dropped and the queue is refreshed by polling, and the
 * screen is not already showing that loading failed (`loadErrorShown`, QM-98).
 */
export function LiveSyncBanner({ status, loadErrorShown }: { status: QueueLiveSyncStatus; loadErrorShown: boolean }) {
  if (!showReconnectingBanner(status, loadErrorShown)) return null;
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
    fontSize: type.small,
  },
});
