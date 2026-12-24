import { useLocalSearchParams } from "expo-router";
import { TextLink } from "../src/ui/TextLink";
import { StyleSheet, Text, View } from "react-native";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { Screen } from "../src/ui/components";
import { PRIVACY_CONTACT_EMAIL, PRIVACY_LEGAL_NAME } from "../src/legal/privacyPolicy";
import { colors, fonts, radius, space, type } from "../src/ui/theme";

const STEPS = [
  "Sign in to Queue Manager in the app or on this website.",
  "Open the Profile tab.",
  "Under Delete account, choose Delete account, enter your password, and confirm.",
];

const DELETED = [
  "Your account: name, email, phone number and password.",
  "Your sign-ins on every device.",
  "Any queue you're in right now is cancelled.",
];

const KEPT = [
  "Your past visits stay in the clinic's totals (such as people served) as anonymous records, without your name, phone number or notes.",
];

/**
 * Public account-deletion page (QM-50). Google Play requires a web link where people can
 * learn how to delete their account and data without installing the app. After an in-app
 * deletion the app lands here with ?done=1.
 */
export default function DeleteAccountScreen() {
  const { done } = useLocalSearchParams<{ done?: string }>();
  useDocumentTitle("Delete your account");

  return (
    <Screen>
      <View style={styles.page}>
        {done === "1" ? (
          <View style={styles.done} accessibilityLiveRegion="polite" aria-live="polite">
            <Text style={styles.doneTitle} accessibilityRole="header">
              Your account has been deleted
            </Text>
            <Text style={styles.body}>You've been signed out. Thanks for using Queue Manager.</Text>
          </View>
        ) : null}

        <Text style={styles.title} accessibilityRole="header">
          Delete your Queue Manager account
        </Text>
        <Text style={styles.body}>
          Queue Manager is run by {PRIVACY_LEGAL_NAME}. You can delete your account and its data at any time.
        </Text>

        <Section heading="In the app or on the web" items={STEPS} numbered />
        <Section heading="What gets deleted" items={DELETED} />
        <Section heading="What we keep" items={KEPT} />

        <View style={styles.section}>
          <Text style={styles.heading} accessibilityRole="header" aria-level={2}>
            Can't sign in, or run a clinic?
          </Text>
          <Text style={styles.body}>
            Email {PRIVACY_CONTACT_EMAIL} from the address you signed up with and ask us to delete your account. Clinic
            owner accounts are deleted this way so the clinic's staff aren't cut off. Walk-in visitors can email us
            with the phone number they gave at the desk; we remove their name, number, age, gender and any visit
            notes ourselves about 90 days after the visit, and our privacy policy says what stays. We reply within 30 days.
          </Text>
        </View>

        <View style={styles.links}>
          <TextLink href={`mailto:${PRIVACY_CONTACT_EMAIL}?subject=Delete%20my%20account`} size="body">
            Email {PRIVACY_CONTACT_EMAIL}
          </TextLink>
          <TextLink href="/privacy" size="body">
            Privacy policy
          </TextLink>
          {done === "1" ? (
            <TextLink href="/" size="body">
              Back to the start
            </TextLink>
          ) : (
            <TextLink href="/login" size="body">
              Sign in to delete your account
            </TextLink>
          )}
        </View>
      </View>
    </Screen>
  );
}

function Section({ heading, items, numbered = false }: { heading: string; items: string[]; numbered?: boolean }) {
  return (
    <View style={styles.section}>
      <Text style={styles.heading} accessibilityRole="header" aria-level={2}>
        {heading}
      </Text>
      {items.map((item, i) => (
        <View key={item} style={styles.item}>
          <Text style={styles.marker} aria-hidden>
            {numbered ? `${i + 1}.` : "•"}
          </Text>
          <Text style={[styles.body, styles.itemText]}>{item}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: space.l, paddingBottom: space.xxl },
  done: { backgroundColor: colors.surface, borderRadius: radius.row, padding: space.l, gap: space.s },
  doneTitle: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink },
  title: { fontFamily: fonts.semibold, fontSize: type.heading, color: colors.ink },
  section: { gap: space.s },
  heading: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink, marginTop: space.s },
  body: { fontFamily: fonts.body, fontSize: type.body, lineHeight: 24, color: colors.ink },
  item: { flexDirection: "row", gap: space.s },
  marker: { fontFamily: fonts.medium, fontSize: type.body, lineHeight: 24, color: colors.ink, minWidth: 16 },
  itemText: { flex: 1 },
  links: { gap: 0, alignItems: "flex-start" },
  // 20px line + 2 × 12px padding = 44px touch target.
});
