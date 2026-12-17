import { useEffect, useRef, type ComponentRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { FocusPressable, SwitchRow } from "../ui/components";
import { colors, fonts, radius, space, type } from "../ui/theme";
import { DESK_SHORTCUTS } from "./deskShortcuts";

/**
 * The desk's keyboard shortcut list (QM-73), opened with "?" or the "Keyboard shortcuts" button.
 * It also holds the switches: shortcuts can be turned off (WCAG 2.1.4, for speech input users
 * whose words could trigger single keys) and the new-arrival chime muted. Focus moves to Close
 * when it opens; the caller returns focus to the button that opened it.
 */
export function ShortcutHelp({
  shortcutsOn,
  onShortcutsOnChange,
  chimeOn,
  onChimeOnChange,
  onClose,
}: {
  shortcutsOn: boolean;
  onShortcutsOnChange: (on: boolean) => void;
  chimeOn: boolean;
  onChimeOnChange: (on: boolean) => void;
  onClose: () => void;
}) {
  const closeRef = useRef<ComponentRef<typeof Pressable>>(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  return (
    <View style={styles.panel} role="dialog" aria-label="Keyboard shortcuts">
      <View style={styles.header}>
        <Text style={styles.title} accessibilityRole="header">
          Keyboard shortcuts
        </Text>
        <FocusPressable
          ref={closeRef}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close keyboard shortcuts"
          style={({ pressed }) => [styles.close, pressed && styles.pressed]}
        >
          <Text style={styles.closeLabel}>Close (Esc)</Text>
        </FocusPressable>
      </View>
      <Text style={styles.note}>
        Keys work when you are not typing in a field. Removing a token has no key, so it always asks first.
      </Text>
      <View style={styles.list}>
        {DESK_SHORTCUTS.map((s) => (
          <View key={s.key} style={styles.row}>
            <Text style={styles.key} accessibilityLabel={s.key === "?" ? "Question mark" : s.key}>
              {s.key}
            </Text>
            <Text style={styles.label}>{s.label}</Text>
          </View>
        ))}
      </View>
      <SwitchRow
        style={styles.switchRow}
        value={shortcutsOn}
        onValueChange={onShortcutsOnChange}
        accessibilityLabel="Keyboard shortcuts on"
        trackColor={{ true: colors.ink, false: colors.controlBorder }}
      >
        <Text style={styles.label}>Keyboard shortcuts on</Text>
      </SwitchRow>
      <SwitchRow
        style={styles.switchRow}
        value={chimeOn}
        onValueChange={onChimeOnChange}
        accessibilityLabel="Chime when a visitor joins"
        trackColor={{ true: colors.ink, false: colors.controlBorder }}
      >
        <Text style={styles.label}>Chime when a visitor joins</Text>
      </SwitchRow>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: space.m,
    padding: space.l,
    borderRadius: radius.row,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.m },
  title: { fontFamily: fonts.semibold, fontSize: type.body, color: colors.ink },
  close: { minHeight: 44, minWidth: 44, justifyContent: "center", paddingHorizontal: space.m },
  closeLabel: { fontFamily: fonts.semibold, fontSize: type.small, color: colors.ink, textDecorationLine: "underline" },
  pressed: { opacity: 0.85 },
  note: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  list: { gap: space.s },
  row: { flexDirection: "row", alignItems: "center", gap: space.m },
  key: {
    minWidth: 32,
    textAlign: "center",
    paddingVertical: 2,
    borderWidth: 1,
    borderColor: colors.controlBorder,
    borderRadius: radius.control,
    fontFamily: fonts.semibold,
    fontSize: type.small,
    color: colors.ink,
  },
  label: { fontFamily: fonts.body, fontSize: type.small, color: colors.ink, flex: 1 },
  switchRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.m, minHeight: 44 },
});
