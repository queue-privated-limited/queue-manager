import type { ComponentProps, ReactNode } from "react";
import { StyleSheet, Text } from "react-native";
import { Link } from "expo-router";
import { FocusPressable } from "./components";
import { colors, fonts, space, touchTarget, type } from "./theme";

/**
 * A standalone underlined text link, such as "Forgot your password?". It is a FocusPressable under
 * the Link, so on Android it shows the keyboard focus ring like every other control (QM-206); a bare
 * `<Link style>` renders a Text that takes focus with nothing drawn. In its own file, not
 * components.tsx, so the components don't load expo-router. A link inside a sentence stays a nested
 * Link: Android doesn't move keyboard focus to it on its own.
 */
export function TextLink({
  href,
  children,
  size = "small",
  align = "flex-start",
}: {
  href: ComponentProps<typeof Link>["href"];
  children: ReactNode;
  size?: "small" | "body";
  align?: "flex-start" | "center";
}) {
  return (
    <Link href={href} asChild>
      {/* Link asChild merges styles onto the DOM element on web; pass a flat object, not an array. */}
      <FocusPressable style={StyleSheet.flatten([styles.box, { alignSelf: align }])} accessibilityRole="link">
        <Text style={[styles.label, size === "body" && styles.labelBody]}>{children}</Text>
      </FocusPressable>
    </Link>
  );
}

const styles = StyleSheet.create({
  box: { minHeight: touchTarget, minWidth: touchTarget, justifyContent: "center", paddingVertical: space.m },
  label: { fontFamily: fonts.medium, fontSize: type.small, lineHeight: 20, color: colors.ink, textDecorationLine: "underline" },
  labelBody: { fontSize: type.body },
});
