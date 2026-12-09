import { useEffect, useState } from "react";
import { BackHandler, Linking, StyleSheet, Text, View } from "react-native";
import * as Updates from "expo-updates";
import { Button } from "../ui/components";
import { colors, fonts, space, type } from "../ui/theme";
import { tryAgain, type UpdateRequired } from "./appVersion";
import { updateRequired } from "./client";
import { UPDATE_REQUIRED_TITLE, updateRequiredDialogProps } from "./updateRequiredModal";

export { UPDATE_REQUIRED_TITLE };

/**
 * Covers every screen when the API says this phone app is too old (QM-116). It is modal (QM-119):
 * the root layout hides the screens underneath from view, touch and screen readers, and they reload
 * after "Try again".
 * The sign-in and the ticket are kept: nothing here signs out or leaves a queue.
 */
export function UpdateRequiredScreen({ info }: { info: UpdateRequired }) {
  const [busy, setBusy] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);

  // Android's back button would otherwise pop the hidden screens underneath.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => sub.remove();
  }, []);

  async function getLatest() {
    if (!info.updateUrl) return;
    setOpenFailed(false);
    try {
      await Linking.openURL(info.updateUrl);
    } catch {
      setOpenFailed(true);
    }
  }

  async function retry() {
    setBusy(true);
    const outcome = await tryAgain(Updates, updateRequired);
    if (outcome === "cleared") setBusy(false);
  }

  return (
    <View style={styles.cover} {...updateRequiredDialogProps}>
      <View style={styles.card}>
        <Text style={styles.title} accessibilityRole="header">
          {UPDATE_REQUIRED_TITLE}
        </Text>
        <Text style={styles.body}>
          This version of Queue Manager is no longer supported. Get the latest version to carry on.
        </Text>
        <Text style={styles.body}>Your place in the queue and your sign-in are kept.</Text>
        {info.updateUrl ? (
          <Button label="Get the latest version" onPress={() => void getLatest()} />
        ) : (
          <Text style={styles.body}>Ask the clinic where to get the latest version of the app.</Text>
        )}
        {openFailed ? (
          <Text style={styles.body} accessibilityLiveRegion="polite" selectable>
            Couldn't open the link. Open {info.updateUrl} in your browser.
          </Text>
        ) : null}
        <Button label="Try again" variant="secondary" loading={busy} loadingLabel="Checking..." onPress={() => void retry()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  cover: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.paper,
    justifyContent: "center",
    padding: space.xl,
  },
  card: { gap: space.l, width: "100%", maxWidth: 420, alignSelf: "center" },
  title: { fontFamily: fonts.semibold, fontSize: type.heading, color: colors.ink },
  body: { fontFamily: fonts.body, fontSize: type.body, lineHeight: 24, color: colors.ink },
});
