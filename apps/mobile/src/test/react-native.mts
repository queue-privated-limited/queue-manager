/**
 * React Native for screen tests under vitest (QM-184). The real `react-native` package ships Flow
 * source and native modules that only Jest's react-native preset can load, so vitest aliases the
 * package to this file (vitest.config.mts). Components render as the host elements React Native
 * Testing Library looks for (`View`, `Text`, `TextInput`, `RCTSwitch`, `RCTScrollView`) with their
 * props passed through, so queries by role, label and text and fireEvent work as they do on a device.
 * Native-only APIs are inert stubs; tests spy on them where a screen's behaviour depends on a call.
 */
import { createElement, forwardRef, useEffect, useImperativeHandle, useRef, type ReactNode } from "react";

type Props = Record<string, unknown> & { children?: ReactNode };

/** A component rendering one host element of the given name, with every prop passed through. */
function host(name: string, defaults: Props = {}) {
  const component = forwardRef<unknown, Props>((props, ref) => createElement(name, { ...defaults, ...props, ref }));
  component.displayName = name;
  return component;
}

export const View = host("View");
export const Text = host("Text");
/** TextInput: its ref has the methods the screens call; focus() moves keyboard focus, on Android too. */
const TextInputHost = forwardRef<unknown, Props>(function TextInput(props, ref) {
  const stop = useFocusStop(props, true);
  useImperativeHandle(ref, () => ({ focus: () => takeFocus(stop), blur: () => undefined, clear: () => undefined, isFocused: () => focused === stop }));
  return createElement("TextInput", { ...props, ...focusEvents(stop) });
});
/** Its State names the field being typed in, natively (React Native Web's can't say). */
export const TextInput = Object.assign(TextInputHost, {
  State: { currentlyFocusedInput: () => (focused?.typing ? focused : null) },
});
/**
 * ScrollView: its ref has the methods a form's reveal of its first error calls (QM-96). There is no
 * layout to measure here, so the reveal stops at the missing content view; tests check the
 * announcement that goes with it instead.
 */
export const ScrollView = forwardRef<unknown, Props>(function ScrollView(props, ref) {
  useImperativeHandle(ref, () => ({ getInnerViewRef: () => null, scrollTo: () => undefined }), []);
  return createElement("RCTScrollView", props);
});
export const KeyboardAvoidingView = host("View");
export const Image = host("Image");
/** Modal: like React Native's, renders nothing until visible. */
export const Modal = forwardRef<unknown, Props>(function Modal(props, ref) {
  return props.visible === true ? createElement("Modal", { ...props, ref }) : null;
});
export const ActivityIndicator = host("View");

type FocusHandler = ((event: { nativeEvent: object }) => void) | undefined;

/** A control that can hold keyboard focus, with its props as last rendered. */
type FocusStop = { props: Props; typing: boolean };

/** The control holding keyboard focus, so moving focus blurs it (QM-210). */
let focused: FocusStop | null = null;
/** Whether Android has put focus on the page's first control, after the one that held it was disabled or removed. */
let atTop = false;

/** Every control on screen that can hold focus, and the one Android's own move lands on, if a test names it. */
const stops = new Set<FocusStop>();
let landing: string | null = null;

/** Names the control Android lands on when the one with focus goes, instead of TOP_OF_PAGE. Null resets it. */
export function setFocusLanding(name: string | null) {
  landing = name;
}

/** Sends a focus event as a device does: later, from the UI thread, but in order. */
function send(stop: FocusStop, handler: "onFocus" | "onBlur") {
  void Promise.resolve().then(() => (stop.props[handler] as FocusHandler)?.({ nativeEvent: {} }));
}

/** Android's own move, once the control with focus is disabled or removed. */
function landElsewhere() {
  focused = null;
  if (Platform.OS !== "android") return;
  const next = [...stops].find((stop) => landing !== null && (stop.props.accessibilityLabel ?? stop.props.label) === landing);
  if (next) takeFocus(next);
  else atTop = true;
}

/** The spoken names of the controls that took focus, in order. For the web, where the app draws no focus ring. */
export const focusLog: unknown[] = [];

export const TOP_OF_PAGE = "(the first control on the page)";

/** The spoken name of the control with keyboard focus, TOP_OF_PAGE once Android has moved it there, or null. */
export function keyboardFocus(): unknown {
  return focused ? focused.props.accessibilityLabel : atTop ? TOP_OF_PAGE : null;
}

function useFocusStop(props: Props, typing: boolean): FocusStop {
  const stop = useRef<FocusStop>({ props, typing }).current;
  stop.props = props;
  // Removed with focus: Android gives focus to the page's first control (ViewGroup.removeViewInternal,
  // rootViewRequestFocus). No blur is sent here: on a device it comes later, and may find no component.
  useEffect(() => {
    stops.add(stop);
    return () => {
      stops.delete(stop);
      if (focused === stop) landElsewhere();
    };
  }, [stop]);
  return stop;
}

/** Records that a control got focus. Returns the one that had it, if another did, to be sent its blur first. */
function moveFocusTo(stop: FocusStop): FocusStop | null {
  const last = focused;
  focused = stop;
  atTop = false;
  return last === stop ? null : last;
}

/** Moves keyboard focus to a control. One that already has it is sent no event. */
function takeFocus(stop: FocusStop) {
  focusLog.push(stop.props.accessibilityLabel);
  if (focused === stop) return;
  const last = moveFocusTo(stop);
  if (last) send(last, "onBlur");
  send(stop, "onFocus");
}

/** A host element's focus events, so a test's fireEvent(control, "focus") moves focus too. */
function focusEvents(stop: FocusStop) {
  return {
    onFocus: (event: { nativeEvent: object }) => {
      (moveFocusTo(stop)?.props.onBlur as FocusHandler)?.(event);
      (stop.props.onFocus as FocusHandler)?.(event);
    },
    onBlur: (event: { nativeEvent: object }) => {
      if (focused === stop) focused = null;
      (stop.props.onBlur as FocusHandler)?.(event);
    },
  };
}

/**
 * Pressable: like React Native's, accessible by default and a touch responder that refuses touches
 * while disabled, so RNTL drops a press on a disabled button there instead of passing it up the tree.
 *
 * Keyboard focus moves to it as on the platform the test sets (QM-210). On Android, ref.focus() does
 * nothing for a view that isn't a text input (React Native's enableImperativeFocus flag is off), and
 * hasTVPreferredFocus takes focus each time it turns true, as ReactViewManager's setter does.
 * Elsewhere ref.focus() takes it.
 *
 * Android's focus also depends on `disabled`, which React Native passes to View.setEnabled
 * (BaseViewManager.setViewState):
 * - disabling the view with focus clears it, and the page's first control gets it (View.setFlags,
 *   clearFocus);
 * - a disabled view refuses focus (View.canTakeFocus), and hasTVPreferredFocus doesn't ask again
 *   when it is enabled.
 *
 * What this can't show: which control Android's own move lands on (a test names one with setFocusLanding);
 * how long a device's focus events take; touch mode, in which a view that once took focus through
 * hasTVPreferredFocus can still be given it; layout; and Tab order.
 */
export const Pressable = forwardRef<unknown, Props>(function Pressable(props, ref) {
  const { style, children, disabled, accessibilityState, accessible, ...rest } = props;
  const stop = useFocusStop(props, false);
  const enabled = !(disabled ?? props["aria-disabled"] ?? (accessibilityState as { disabled?: boolean } | undefined)?.disabled);
  useImperativeHandle(ref, () => ({
    focus: () => {
      // The browser gives a disabled button no focus either.
      if (Platform.OS !== "android" && enabled) takeFocus(stop);
    },
    blur: () => undefined,
  }));
  useEffect(() => {
    if (enabled || Platform.OS !== "android" || focused !== stop) return;
    send(stop, "onBlur");
    landElsewhere();
  }, [enabled, stop]);
  const preferred = props.hasTVPreferredFocus === true;
  useEffect(() => {
    // Only a change to true takes focus, as on the device.
    if (preferred && enabled && Platform.OS === "android") takeFocus(stop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferred]);
  // Never held down in a test: a press is one event.
  const pressed = false;
  const resolvedStyle = typeof style === "function" ? (style as (s: { pressed: boolean }) => unknown)({ pressed }) : style;
  const resolvedChildren: ReactNode =
    typeof children === "function" ? (children as (s: { pressed: boolean }) => ReactNode)({ pressed }) : (children as ReactNode);
  return createElement(
    "View",
    {
      ...rest,
      ...focusEvents(stop),
      accessible: accessible !== false,
      accessibilityState: { ...(accessibilityState as object | undefined), ...(disabled ? { disabled: true } : {}) },
      style: resolvedStyle,
      onStartShouldSetResponder: () => !disabled,
    },
    resolvedChildren,
  );
});

export const Switch = forwardRef<unknown, Props>(function Switch(props, ref) {
  return createElement("RCTSwitch", { accessibilityRole: "switch", ...props, ref });
});

type Style = Record<string, unknown>;
function flatten(style: unknown): Style | undefined {
  if (!style) return undefined;
  if (Array.isArray(style)) return style.reduce<Style>((all, s) => ({ ...all, ...flatten(s) }), {});
  return style as Style;
}

export const StyleSheet = {
  create: <T,>(styles: T): T => styles,
  flatten,
  compose: (a: unknown, b: unknown) => [a, b],
  hairlineWidth: 1,
  absoluteFill: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 },
  absoluteFillObject: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 },
};

/** A phone: the screens take their native paths (announcements, no keyboard shortcuts). */
export const Platform = {
  OS: "ios" as string,
  Version: "18.0",
  select: <T,>(options: { ios?: T; native?: T; default?: T }) => options.ios ?? options.native ?? options.default,
};

const subscription = () => ({ remove: () => undefined });

export const AccessibilityInfo = {
  announceForAccessibility: (_message: string) => undefined,
  isReduceMotionEnabled: () => Promise.resolve(true),
  isScreenReaderEnabled: () => Promise.resolve(false),
  addEventListener: subscription,
};

export const AppState = { currentState: "active", addEventListener: subscription };
export const BackHandler = { addEventListener: subscription };
export const Linking = { openURL: () => Promise.resolve() };
export const Vibration = { vibrate: () => undefined, cancel: () => undefined };
export const Keyboard = { dismiss: () => undefined, addListener: subscription };

const window = { width: 390, height: 844, scale: 3, fontScale: 1 };
export const Dimensions = { get: () => window, addEventListener: subscription };
export const useWindowDimensions = () => window;

/** Animated, with values that jump straight to their target (the ring's motion isn't under test). */
class AnimatedValue {
  private value: number;
  constructor(value: number) {
    this.value = value;
  }
  setValue(value: number) {
    this.value = value;
  }
  interpolate() {
    return this;
  }
}
export const Animated = {
  Value: AnimatedValue,
  View,
  Text,
  timing: (value: AnimatedValue, config: { toValue: number }) => ({
    start: (done?: () => void) => {
      value.setValue(config.toValue);
      done?.();
    },
    stop: () => undefined,
  }),
  createAnimatedComponent: <T,>(component: T): T => component,
};

const identity = (t: number) => t;
export const Easing = {
  linear: identity,
  cubic: identity,
  quad: identity,
  ease: identity,
  in: (e: (t: number) => number) => e,
  out: (e: (t: number) => number) => e,
  inOut: (e: (t: number) => number) => e,
};
