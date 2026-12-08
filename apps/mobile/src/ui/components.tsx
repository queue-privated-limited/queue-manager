import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type Ref,
} from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { HeaderHeightContext } from "expo-router/react-navigation";
import type { QueueStatus } from "@qm/shared";
import { buttonA11y } from "./buttonA11y";
import { statusPill } from "./statusPill";
import { colors, fonts, radius, space, touchTarget, type } from "./theme";
import { CONTENT_MAX_WIDTH, WIDE_MAX_WIDTH } from "./layout";
import { revealScrollY } from "./reveal";

/** Scrolls the current Screen so a block that just appeared is fully visible (QM-97). */
type Reveal = (node: ComponentRef<typeof View> | null) => void;
const RevealContext = createContext<Reveal>(() => undefined);

/**
 * For a block that opens in place, such as an inline confirmation: call the returned function
 * from the block's onLayout with its ref, and the screen scrolls just enough to show all of it.
 */
export function useRevealInScreen(): Reveal {
  return useContext(RevealContext);
}

/**
 * Page scaffold: paper ground, a centred column, scrolls when content is tall.
 * `wide` widens the column for staff desks (two columns on desktop, QM-54).
 */
export function Screen({
  children,
  style,
  wide = false,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  wide?: boolean;
}) {
  // Height of the navigation header above this screen, or 0 outside a navigator.
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollY = useRef(0);
  const viewportHeight = useRef(0);
  const reveal = useCallback<Reveal>((node) => {
    if (!node) return;
    if (Platform.OS === "web") {
      // react-native-web renders a View as a DOM element.
      (node as unknown as { scrollIntoView?: (options: object) => void }).scrollIntoView?.({
        block: "nearest",
        behavior: "smooth",
      });
      return;
    }
    const content = scrollRef.current?.getInnerViewRef();
    if (!content) return;
    node.measureLayout(
      content,
      (_x: number, top: number, _width: number, height: number) => {
        const y = revealScrollY(
          { top, height },
          { scrollY: scrollY.current, viewportHeight: viewportHeight.current },
          space.l,
        );
        if (y !== null) scrollRef.current?.scrollTo({ y, animated: true });
      },
      () => undefined,
    );
  }, []);
  const scroll = (
    // "handled": on native, a tap on a button while the keyboard is open reaches the button
    // instead of only dismissing the keyboard.
    <ScrollView
      ref={scrollRef}
      style={styles.screen}
      contentContainerStyle={[styles.screenContent, { maxWidth: wide ? WIDE_MAX_WIDTH : CONTENT_MAX_WIDTH }, style]}
      keyboardShouldPersistTaps="handled"
      onScroll={(e) => {
        scrollY.current = e.nativeEvent.contentOffset.y;
      }}
      scrollEventThrottle={32}
      onLayout={(e) => {
        viewportHeight.current = e.nativeEvent.layout.height;
      }}
    >
      <RevealContext.Provider value={reveal}>{children}</RevealContext.Provider>
    </ScrollView>
  );
  if (Platform.OS === "web") return scroll;
  // QM-92: the app draws edge to edge on Android, so the window no longer shrinks for the
  // keyboard and a focused field ended up underneath it. Padding the screen by the keyboard's
  // height shrinks the scroll view, which then keeps the focused field in view. The offset is the
  // header, because this view's position is measured below it.
  return (
    <KeyboardAvoidingView style={styles.screen} behavior="padding" keyboardVerticalOffset={headerHeight}>
      {scroll}
    </KeyboardAvoidingView>
  );
}

type ButtonVariant = "primary" | "secondary" | "danger";

export function Button({
  label,
  onPress,
  variant = "primary",
  loading = false,
  loadingLabel,
  disabled = false,
  style,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  loading?: boolean;
  /** Shown while loading, e.g. "Saving..." (defaults to the label). */
  loadingLabel?: string;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Spoken name when the visible label is ambiguous, e.g. per-row "Start token 3". */
  accessibilityLabel?: string;
}) {
  const inactive = disabled || loading;
  // QM-94: the name and states are always set, never undefined, so Android rewrites the
  // description when loading ends instead of keeping a stale "busy" (see buttonA11y).
  const a11y = buttonA11y({ label, accessibilityLabel, loading, loadingLabel, disabled });
  return (
    <Pressable
      onPress={onPress}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={a11y.accessibilityLabel}
      accessibilityState={a11y.accessibilityState}
      aria-disabled={a11y.accessibilityState.disabled}
      aria-busy={a11y.accessibilityState.busy}
      style={({ pressed }) => [
        styles.button,
        buttonVariants[variant],
        pressed && !inactive && styles.buttonPressed,
        disabled && styles.buttonInactive, // loading keeps full contrast; the spinner shows it's busy
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={variant === "secondary" ? colors.ink : colors.onInk} size="small" />
      ) : null}
      <Text style={[styles.buttonLabel, buttonLabelVariants[variant]]}>
        {loading ? (loadingLabel ?? label) : label}
      </Text>
    </Pressable>
  );
}

/** Text input with a visible label (labels are not placeholders), optional hint and error. */
export function TextField({
  label,
  hint,
  error,
  containerStyle,
  ref,
  containerRef,
  errorKey,
  ...input
}: TextInputProps & {
  label: string;
  hint?: string;
  error?: string | null;
  containerStyle?: StyleProp<ViewStyle>;
  /** React 19: ref is a plain prop on function components (used to move focus between fields). */
  ref?: Ref<ComponentRef<typeof TextInput>>;
  /** The whole field (label, input, error), e.g. to scroll it into view after a failed submit (QM-96). */
  containerRef?: Ref<ComponentRef<typeof View>>;
  /** Change it (e.g. per failed submit) to announce the same error again (QM-96). */
  errorKey?: string | number;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View ref={containerRef} style={[styles.field, containerStyle]}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        ref={ref}
        accessibilityLabel={input.accessibilityLabel ?? label}
        accessibilityHint={input.accessibilityHint ?? error ?? hint}
        placeholderTextColor={colors.muted}
        {...input}
        onFocus={(e) => {
          setFocused(true);
          input.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          input.onBlur?.(e);
        }}
        style={[styles.input, focused && styles.inputFocused, error ? styles.inputError : null, input.style]}
      />
      {error ? (
        <Text key={errorKey} style={styles.fieldError} accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : hint ? (
        <Text style={styles.fieldHint}>{hint}</Text>
      ) : null}
    </View>
  );
}

/** Queue status as a sentence-case pill (replaces "ONLINE • NOTIFIED" strings). */
export function StatusPill({ status, style }: { status: QueueStatus; style?: StyleProp<ViewStyle> }) {
  const pill = statusPill(status);
  return (
    <View style={[styles.pill, { backgroundColor: pill.bg }, style]}>
      <Text style={[styles.pillLabel, { color: pill.fg }]}>{pill.label}</Text>
    </View>
  );
}

/** Board-style numeral (Big Shoulders Display) for tokens, counts and KPIs only. */
export function Numeral({
  children,
  size = type.display.s,
  color = colors.ink,
  style,
}: {
  children: ReactNode;
  size?: number;
  color?: string;
  style?: StyleProp<TextStyle>;
}) {
  return (
    <Text
      style={[
        { fontFamily: fonts.display, fontSize: size, lineHeight: Math.round(size * 1.05), color, fontVariant: ["tabular-nums"] },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

const buttonVariants = StyleSheet.create({
  primary: { backgroundColor: colors.ink },
  secondary: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  danger: { backgroundColor: colors.rose },
});

const buttonLabelVariants = StyleSheet.create({
  primary: { color: colors.onInk },
  secondary: { color: colors.ink },
  danger: { color: colors.onInk },
});

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  // No `flex: 1` here: on a ScrollView content container it caps height and stops scrolling.
  screenContent: { flexGrow: 1, width: "100%", alignSelf: "center", padding: space.xl, gap: space.l },
  button: {
    minHeight: 48,
    minWidth: touchTarget,
    borderRadius: radius.control,
    paddingHorizontal: space.xl,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.s,
  },
  buttonPressed: { opacity: 0.85 },
  buttonInactive: { opacity: 0.55 },
  buttonLabel: { fontFamily: fonts.semibold, fontSize: type.body },
  field: { gap: space.xs },
  fieldLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.controlBorder,
    borderRadius: radius.control,
    backgroundColor: colors.surface,
    paddingHorizontal: space.m,
    fontFamily: fonts.body,
    fontSize: type.body,
    color: colors.ink,
  },
  inputFocused: { borderColor: colors.ink, borderWidth: 2, paddingHorizontal: space.m - 1 },
  inputError: { borderColor: colors.rose },
  fieldHint: { fontFamily: fonts.body, fontSize: type.caption, color: colors.muted },
  fieldError: { fontFamily: fonts.medium, fontSize: type.caption, color: colors.rose },
  pill: { alignSelf: "flex-start", borderRadius: radius.pill, paddingHorizontal: space.m, paddingVertical: space.xs },
  pillLabel: { fontFamily: fonts.semibold, fontSize: type.caption },
});
