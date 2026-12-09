import { useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { Button } from "../ui/components";
import { colors, fonts, space, type } from "../ui/theme";
import { browserAlertPrompt, type BrowserAlertState } from "./calledSignal";

/**
 * Under a waiting ticket on the web (QM-68): what will tell the visitor they're being called, and
 * a button to allow this browser's notifications. The browser only asks after that tap, never on
 * page load. Not shown in the phone app, which vibrates instead.
 */
export function BrowserAlertsControl({ state, onAllow }: { state: BrowserAlertState; onAllow: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  if (Platform.OS !== "web") return null;
  const prompt = browserAlertPrompt(state);
  return (
    <View style={styles.box} accessibilityLiveRegion="polite" aria-live="polite">
      <Text style={styles.text}>{prompt.text}</Text>
      {prompt.offer ? (
        <Button
          label="Notify me when I'm called"
          loadingLabel="Waiting for your browser..."
          variant="secondary"
          loading={asking}
          onPress={() => {
            setAsking(true);
            void onAllow().finally(() => setAsking(false));
          }}
          style={styles.button}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignSelf: "stretch", gap: space.s, alignItems: "center" },
  text: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted, textAlign: "center" },
  button: { alignSelf: "stretch" },
});
