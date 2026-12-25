import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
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
  Switch,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type SwitchProps,
  type TextInputProps,
  type TextStyle,
  type ViewProps,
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

const DarkSurfaceContext = createContext(false);

/**
 * Wraps the content of a box painted ink, such as the desk's Now serving board or its Undo bar, so its
 * focusable controls draw the light focus ring (QM-209). It adds no view, so it never changes layout
 * or Android's focus order. Put it inside the painted View, around everything the View holds. A light
 * box painted inside a dark one wraps its own content in `<DarkSurface dark={false}>`, back to the ink ring.
 */
export function DarkSurface({ dark = true, children }: { dark?: boolean; children: ReactNode }) {
  return <DarkSurfaceContext.Provider value={dark}>{children}</DarkSurfaceContext.Provider>;
}

const FocusWithinContext = createContext<{
  onFocusChange: (focused: boolean) => void;
  onFocusLost?: () => void;
  hideRing: boolean;
  announce?: (message: string) => void;
} | null>(null);

/**
 * Tells a screen when keyboard focus enters or leaves the controls it wraps (QM-210): each control that
 * draws the focus ring (FocusPressable, Button, Chip, FocusGroup, SwitchRow) reports its focus and blur.
 * On Android that is also how a screen knows a keyboard is in use: React Native's views take focus
 * only from keys, the D-pad and switch access, never from a tap. Like DarkSurface, it adds no view.
 *
 * `onFocusLost` is called when a wrapped control is removed while it has focus. It runs as React removes
 * it, before the screen's layout effects and before Android hears of it, so a layout effect can choose
 * where focus goes. The nearest FocusWithin is the one told.
 *
 * `hideRing` hides the focus ring in it, and in any FocusWithin inside: for a control that keeps focus
 * after a touch (see Button's takeFocus).
 *
 * `announce` is the screen's announcer (useAnnouncer), for a Button in it, or in any FocusWithin inside, to
 * say that it refused a key (see Button's pressAtOnce). Give it wherever a button uses takeFocus.
 */
export function FocusWithin({
  onFocusChange,
  onFocusLost,
  hideRing = false,
  announce,
  children,
}: {
  onFocusChange: (focused: boolean) => void;
  onFocusLost?: () => void;
  hideRing?: boolean;
  announce?: (message: string) => void;
  children: ReactNode;
}) {
  const outer = useContext(FocusWithinContext);
  const value = { onFocusChange, onFocusLost, hideRing: hideRing || Boolean(outer?.hideRing), announce: announce ?? outer?.announce };
  return <FocusWithinContext.Provider value={value}>{children}</FocusWithinContext.Provider>;
}

/**
 * QM-206: keyboard focus, drawn. Android draws no focus highlight for React Native views, so with a
 * hardware keyboard or switch access (TalkBack off) focus moved with nothing on screen to show it.
 * A control that takes focus reports it (onFocus/onBlur) and draws this ring while it has it. Android
 * moves focus only for keys, the D-pad and switch access: React Native's views aren't focusable in
 * touch mode, so a tap never shows the ring. The exception is a button once given focus by takeFocus; its
 * screen hides the ring after a touch (FocusWithin's hideRing). The web keeps the browser's own :focus-visible ring,
 * which already stays off for mouse clicks; drawing one there too would draw two, and show on clicks.
 * iOS draws its own for Full Keyboard Access.
 *
 * QM-209: the ring is ink, which can't be seen on an ink surface. Inside a DarkSurface it is drawn
 * light instead (onInk), so it keeps WCAG 1.4.11's 3:1 against the surface behind it (theme nonTextPairs).
 */
function useFocusRing<E>(own: { onFocus?: ((e: E) => void) | null; onBlur?: ((e: E) => void) | null }) {
  const [focused, setFocused] = useState(false);
  const onDark = useContext(DarkSurfaceContext);
  const within = useContext(FocusWithinContext);
  /** `focused` as of the last event, not the last render: a blur may be waiting for its render. */
  const hasFocus = useRef(false);
  const latestWithin = useRef(within);
  useLayoutEffect(() => {
    latestWithin.current = within;
  });
  useLayoutEffect(
    () => () => {
      if (hasFocus.current) latestWithin.current?.onFocusLost?.();
    },
    [],
  );
  return {
    ring: focused && !within?.hideRing && Platform.OS === "android" ? (onDark ? styles.focusRingOnDark : styles.focusRing) : null,
    onFocus: (e: E) => {
      hasFocus.current = true;
      setFocused(true);
      within?.onFocusChange(true);
      own.onFocus?.(e);
    },
    onBlur: (e: E) => {
      hasFocus.current = false;
      setFocused(false);
      within?.onFocusChange(false);
      own.onBlur?.(e);
    },
  };
}

/**
 * A Pressable that shows the focus ring while it has keyboard focus (QM-206). Every pressable control
 * uses it, directly or through Button, Chip or TextLink (src/ui/TextLink.tsx).
 */
export function FocusPressable({ style, onFocus, onBlur, ...props }: ComponentProps<typeof Pressable>) {
  const { ring, ...handlers } = useFocusRing({ onFocus, onBlur });
  return (
    <Pressable
      {...props}
      {...handlers}
      // Without a ring the style passes through as given: expo-router's Link asChild needs a flat object on web.
      style={typeof style === "function" ? (state) => [style(state), ring] : ring ? [style, ring] : style}
    />
  );
}

/**
 * One keyboard and screen-reader stop for content that reads as one item, such as a queue row's token
 * and name (QM-141). Android gives an accessible View keyboard focus, so it shows the focus ring too (QM-206).
 */
export function FocusGroup({ style, onFocus, onBlur, ...props }: ViewProps) {
  const { ring, ...handlers } = useFocusRing({ onFocus, onBlur });
  return <View {...props} {...handlers} accessible style={ring ? [style, ring] : style} />;
}

/** One option of a radio group shown as a chip, such as a gender, a location or a date range. */
export function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <FocusPressable
      style={[styles.chip, selected && styles.chipSelected]}
      onPress={onPress}
      accessibilityRole="radio"
      aria-checked={selected}
    >
      <Text style={[styles.chipLabel, selected && styles.chipLabelSelected]}>{label}</Text>
    </FocusPressable>
  );
}

type SwitchRowProps = {
  value: boolean;
  onValueChange: (value: boolean) => void;
  accessibilityLabel: string;
  /** Read after the label, for visible text beside the switch that the label doesn't say. */
  accessibilityHint?: string;
  /** For a switch that is unavailable, not for one whose change is being saved. */
  disabled?: boolean;
  /** QM-235: refuses changes for a moment while one is saved. As Button's busy: dimmed, and on Android still enabled, so it keeps keyboard focus. */
  busy?: boolean;
  trackColor?: SwitchProps["trackColor"];
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
};

/**
 * A switch with its visible text before it. While it has keyboard focus the whole row, text included,
 * shows the focus ring (QM-206).
 *
 * On Android the row itself is the switch (QM-208). React Native's native Android Switch takes keyboard
 * focus but never reports it (ReactSwitchManager.addEventEmitters doesn't call BaseViewManager's, which
 * attaches the focus listener), and JS can't make it unfocusable. So the row is one FocusPressable with
 * the switch role and state, Enter, Space or a tap anywhere on it toggles, and the switch is drawn.
 * Elsewhere the native Switch takes focus: iOS draws its own ring, and the web its :focus-visible one.
 * collapsable={false} keeps the row one native view, so its place in the focus order never moves.
 */
export function SwitchRow({ style, children, value, onValueChange, disabled = false, busy = false, accessibilityLabel, accessibilityHint, trackColor }: SwitchRowProps) {
  if (Platform.OS !== "android") {
    return (
      <View style={style} collapsable={false}>
        {children}
        <Switch
          value={value}
          onValueChange={onValueChange}
          disabled={disabled || busy}
          accessibilityLabel={accessibilityLabel}
          accessibilityHint={accessibilityHint}
          trackColor={trackColor}
        />
      </View>
    );
  }
  const track = (value ? trackColor?.true : trackColor?.false) ?? (value ? colors.ink : colors.controlBorder);
  return (
    <FocusPressable
      style={style}
      // Pressable already keeps itself one native view; said here too, as the focus order depends on it.
      collapsable={false}
      onPress={busy ? refusePress : () => onValueChange(!value)}
      android_disableSound={busy}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ checked: value, disabled, busy }}
    >
      {children}
      <View style={[styles.switchTrack, { backgroundColor: track }, value && styles.switchTrackOn, (disabled || busy) && styles.buttonInactive]}>
        <View style={styles.switchThumb} />
      </View>
    </FocusPressable>
  );
}

/** The press of a button or switch that is working on its last one and can't be disabled (see Button's busy). */
const refusePress = () => undefined;

/** How long a button refuses keys after its screen moved focus to it: long enough to see that it moved. */
const FOCUS_SETTLE_MS = 1000;

/** Whether a time is within the last FOCUS_SETTLE_MS. A clock set back since then doesn't count. */
function justNow(at: number | null): boolean {
  if (at === null) return false;
  const elapsed = Date.now() - at;
  return elapsed >= 0 && elapsed < FOCUS_SETTLE_MS;
}

/**
 * Whether a press came from a key, or a screen reader's activation, not a touch or click. A browser's click
 * has detail 0 then. Natively it is a click event, without the touches of a touch.
 */
function pressedByKey(event: GestureResponderEvent): boolean {
  const native = event.nativeEvent as { detail?: number; touches?: unknown };
  return Platform.OS === "web" ? native.detail === 0 : native.touches === undefined;
}

/**
 * A browser clicks the focused button again for each repeat of a held Enter, and for a held Space once it is
 * let go, even on a button that got focus while the key was down. So a repeat presses nothing. Android
 * clicks only the view the key went down on (View.onKeyDown, onKeyUp).
 */
const ignoreHeldKey = {
  onKeyDown: (event: { nativeEvent: { key?: string; repeat?: boolean }; preventDefault: () => void }) => {
    const { key, repeat } = event.nativeEvent;
    if (repeat && (key === "Enter" || key === " ")) event.preventDefault();
  },
};

type ButtonVariant = "primary" | "secondary" | "danger";

export function Button({
  label,
  onPress,
  variant = "primary",
  loading = false,
  loadingLabel,
  busy = false,
  disabled = false,
  style,
  accessibilityLabel,
  takeFocus = false,
  pressAtOnce = false,
  onFocus,
  onBlur,
}: {
  label: string;
  onPress: (event: GestureResponderEvent) => void;
  variant?: ButtonVariant;
  loading?: boolean;
  /** Shown while loading, e.g. "Saving..." (defaults to the label). */
  loadingLabel?: string;
  /**
   * QM-210: refuses presses for a moment while a request it belongs to runs, such as a row's No-show
   * while the row's status changes. Dimmed, as disabled is, with no spinner.
   *
   * While loading or busy, a button on Android stays enabled and refuses presses itself. `disabled` there
   * is View.setEnabled(false), which moves keyboard focus from the button just pressed to the first control
   * on the page, and a disabled view can't take focus (takeFocus) either. Use `disabled` for a button
   * that is unavailable, not for one whose press is being worked on.
   */
  busy?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Spoken name when the visible label is ambiguous, e.g. per-row "Start token 3". */
  accessibilityLabel?: string;
  /**
   * QM-210: the button takes keyboard focus each time this turns true; set it back to false once it
   * has (onFocus). On Android, ref.focus() does nothing for a view that isn't a text input (React
   * Native's enableImperativeFocus flag is off), so there it is hasTVPreferredFocus, whose setter
   * requests focus when it turns true. That setter also makes the view focusable in touch mode, so
   * ask for focus only while a keyboard is in use (see FocusWithin), or a tap would show the ring.
   */
  takeFocus?: boolean;
  /**
   * QM-210: focus given by takeFocus often comes as another control goes, so an Enter meant for that one
   * can land here. The button therefore refuses keys for its first second with such focus, and tells
   * screen readers. Touches and clicks are never refused. Set this for a button where a quick press is
   * wanted and does no harm, such as Undo.
   */
  pressAtOnce?: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  const android = Platform.OS === "android";
  const inactive = disabled || loading || busy;
  const keepsFocus = android && (loading || busy);
  // QM-94: the name and states are always set, never undefined, so Android rewrites the
  // description when loading ends instead of keeping a stale "busy" (see buttonA11y).
  const a11y = buttonA11y({ label, accessibilityLabel, loading, loadingLabel, disabled: disabled || busy, keepsFocus });
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  useEffect(() => {
    if (takeFocus && !android) ref.current?.focus();
  }, [takeFocus, android]);
  const within = useContext(FocusWithinContext);
  /**
   * When takeFocus last turned true. Android's focus event comes later, and takeFocus may be false again by
   * then: Android can first focus another control, whose event ends the screen's request.
   */
  const askedAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (takeFocus) askedAt.current = Date.now();
  }, [takeFocus]);
  /** When takeFocus last gave this button focus, until focus leaves. */
  const givenFocusAt = useRef<number | null>(null);
  const press = (event: GestureResponderEvent) => {
    if (justNow(givenFocusAt.current) && pressedByKey(event)) within?.announce?.(`Focus just moved to ${a11y.accessibilityLabel}. Press again to use it.`);
    else onPress(event);
  };
  return (
    <FocusPressable
      ref={ref}
      {...(Platform.OS === "web" ? ignoreHeldKey : null)}
      hasTVPreferredFocus={android && takeFocus}
      onFocus={() => {
        if (!pressAtOnce && (takeFocus || justNow(askedAt.current))) givenFocusAt.current = Date.now();
        askedAt.current = null;
        onFocus?.();
      }}
      onBlur={() => {
        givenFocusAt.current = null;
        onBlur?.();
      }}
      onPress={keepsFocus ? refusePress : press}
      android_disableSound={keepsFocus}
      disabled={inactive && !keepsFocus}
      accessibilityRole="button"
      accessibilityLabel={a11y.accessibilityLabel}
      accessibilityState={a11y.accessibilityState}
      aria-disabled={a11y.accessibilityState.disabled}
      aria-busy={a11y.accessibilityState.busy}
      style={({ pressed }) => [
        styles.button,
        buttonVariants[variant],
        pressed && !inactive && styles.buttonPressed,
        (disabled || busy) && styles.buttonInactive, // loading keeps full contrast; the spinner shows it's busy
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={variant === "secondary" ? colors.ink : colors.onInk} size="small" />
      ) : null}
      <Text style={[styles.buttonLabel, buttonLabelVariants[variant]]}>
        {loading ? (loadingLabel ?? label) : label}
      </Text>
    </FocusPressable>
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
  // QM-206: 2px ink, as the text field's focus border, drawn outside the control so it never shifts the
  // layout. Ink is at least 3:1 on paper and surface (theme nonTextPairs, WCAG 1.4.11).
  focusRing: { outlineWidth: 2, outlineStyle: "solid", outlineColor: colors.ink, outlineOffset: 2 },
  // QM-209: the same ring inside a DarkSurface, in onInk, which is at least 3:1 on ink (theme nonTextPairs).
  focusRingOnDark: { outlineWidth: 2, outlineStyle: "solid", outlineColor: colors.onInk, outlineOffset: 2 },
  chip: {
    minHeight: 44,
    paddingHorizontal: space.l,
    justifyContent: "center",
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: colors.controlBorder,
    backgroundColor: colors.surface,
  },
  chipSelected: { backgroundColor: colors.ink, borderColor: colors.ink },
  chipLabel: { fontFamily: fonts.medium, fontSize: type.small, color: colors.ink },
  chipLabelSelected: { color: colors.onInk },
  // QM-208: Android's SwitchRow draws its switch, since the native one hides its keyboard focus from JS.
  // The track takes the row's trackColor, by default ink when on and the control border when off.
  switchTrack: { width: 44, height: 24, borderRadius: 12, padding: 2, justifyContent: "center" },
  switchTrackOn: { alignItems: "flex-end" },
  switchThumb: { width: 20, height: 20, borderRadius: 10, backgroundColor: colors.surface },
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
  fieldHint: { fontFamily: fonts.body, fontSize: type.small, color: colors.muted },
  fieldError: { fontFamily: fonts.medium, fontSize: type.small, color: colors.rose },
  pill: { alignSelf: "flex-start", borderRadius: radius.pill, paddingHorizontal: space.m, paddingVertical: space.xs },
  pillLabel: { fontFamily: fonts.semibold, fontSize: type.small },
});
