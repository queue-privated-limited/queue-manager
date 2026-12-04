import { Link } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { useDocumentTitle } from "../src/ui/useDocumentTitle";
import { Screen } from "../src/ui/components";
import { PRIVACY_CONTACT_EMAIL, privacyPolicy } from "../src/legal/privacyPolicy";
import { colors, fonts, space, type } from "../src/ui/theme";

/** Public privacy policy (QM-46): the Play listing's privacy URL, readable without signing in. */
export default function PrivacyScreen() {
  useDocumentTitle("Privacy policy");
  return (
    <Screen>
      <View style={styles.page}>
        <Text style={styles.title} accessibilityRole="header">
          Privacy policy
        </Text>
        <Text style={styles.meta}>Effective {privacyPolicy.effectiveDate}</Text>
        <Text style={styles.body}>{privacyPolicy.intro}</Text>
        {privacyPolicy.sections.map((section) => (
          <View key={section.heading} style={styles.section}>
            <Text style={styles.heading} accessibilityRole="header" aria-level={2}>
              {section.heading}
            </Text>
            {section.paragraphs.map((p) => (
              <Text key={p} style={styles.body}>
                {p}
              </Text>
            ))}
            {section.bullets?.map((b) => (
              <View key={b} style={styles.bullet}>
                <Text style={styles.body} aria-hidden>
                  {"•"}
                </Text>
                <Text style={[styles.body, styles.bulletText]}>{b}</Text>
              </View>
            ))}
          </View>
        ))}
        <Link href={`mailto:${PRIVACY_CONTACT_EMAIL}`} style={styles.link}>
          Email {PRIVACY_CONTACT_EMAIL}
        </Link>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { gap: space.l, paddingBottom: space.xxl },
  title: { fontFamily: fonts.semibold, fontSize: type.heading, color: colors.ink },
  meta: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  section: { gap: space.s },
  heading: { fontFamily: fonts.semibold, fontSize: type.title, color: colors.ink, marginTop: space.s },
  body: { fontFamily: fonts.body, fontSize: type.body, lineHeight: 24, color: colors.ink },
  bullet: { flexDirection: "row", gap: space.s },
  bulletText: { flex: 1 },
  // 20px line + 2 × 12px padding = 44px touch target.
  link: { fontFamily: fonts.medium, fontSize: type.body, lineHeight: 20, color: colors.ink, textDecorationLine: "underline", paddingVertical: space.m, alignSelf: "flex-start" },
});
