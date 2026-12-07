import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { AccessibilityInfo, Platform, StyleSheet, Text } from "react-native";

/**
 * Screen-reader announcements that work on web too (QM-63, QM-64). A live region that appears
 * already filled is often not read out, so announce explicitly. Native uses
 * announceForAccessibility; react-native-web's version is a no-op, so on web an always-mounted,
 * visually hidden live region gets the text instead. Render `region` once, near the screen's top.
 */
export function useAnnouncer(politeness: "polite" | "assertive" = "assertive"): {
  announce: (message: string) => void;
  region: ReactElement | null;
} {
  const [text, setText] = useState("");
  // Timers live in a ref so re-renders don't cancel them; only a new message or unmounting does.
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const announce = useCallback((message: string) => {
    if (Platform.OS !== "web") {
      AccessibilityInfo.announceForAccessibility(message);
      return;
    }
    // Clear, then set on the next tick so a repeated message is announced again; clear afterwards
    // so stale text isn't left in the page.
    timers.current.forEach(clearTimeout);
    setText("");
    timers.current = [setTimeout(() => setText(message), 50), setTimeout(() => setText(""), 5_000)];
  }, []);

  const region =
    Platform.OS === "web" ? (
      <Text style={styles.visuallyHidden} aria-live={politeness}>
        {text}
      </Text>
    ) : null;
  return { announce, region };
}

const styles = StyleSheet.create({
  visuallyHidden: { position: "absolute", width: 1, height: 1, margin: -1, overflow: "hidden" },
});
