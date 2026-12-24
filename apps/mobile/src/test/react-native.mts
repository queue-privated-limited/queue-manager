/**
 * React Native for screen tests under vitest (QM-184). The real `react-native` package ships Flow
 * source and native modules that only Jest's react-native preset can load, so vitest aliases the
 * package to this file (vitest.config.mts). Components render as the host elements React Native
 * Testing Library looks for (`View`, `Text`, `TextInput`, `RCTSwitch`, `RCTScrollView`) with their
 * props passed through, so queries by role, label and text and fireEvent work as they do on a device.
 * Native-only APIs are inert stubs; tests spy on them where a screen's behaviour depends on a call.
 */
import { createElement, forwardRef, useEffect, useImperativeHandle, type ReactNode } from "react";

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
export const TextInput = forwardRef<unknown, Props>(function TextInput(props, ref) {
  useImperativeHandle(ref, () => ({ focus: () => takeFocus(props), blur: () => undefined, clear: () => undefined, isFocused: () => false }));
  return createElement("TextInput", props);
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

/** The props of the control holding keyboard focus, so moving focus blurs it (QM-210). */
let focused: Props | null = null;

/** The spoken names of the controls that took focus, in order. For the web, where the app draws no focus ring. */
export const focusLog: unknown[] = [];

/** Moves keyboard focus to a control: the last one gets onBlur, this one onFocus, as on a device. */
function takeFocus(props: Props) {
  focusLog.push(props.accessibilityLabel);
  const last = focused;
  focused = props;
  if (last && last !== props) (last.onBlur as FocusHandler)?.({ nativeEvent: {} });
  (props.onFocus as FocusHandler)?.({ nativeEvent: {} });
}

/**
 * Pressable: like React Native's, accessible by default and a touch responder that refuses touches
 * while disabled, so RNTL drops a press on a disabled button there instead of passing it up the tree.
 *
 * Keyboard focus moves to it as on the platform the test sets (QM-210). On Android, ref.focus() does
 * nothing for a view that isn't a text input (React Native's enableImperativeFocus flag is off), and
 * hasTVPreferredFocus takes focus each time it turns true, as ReactViewManager's setter does.
 * Elsewhere ref.focus() takes it.
 */
export const Pressable = forwardRef<unknown, Props>(function Pressable(props, ref) {
  const { style, children, disabled, accessibilityState, accessible, ...rest } = props;
  useImperativeHandle(ref, () => ({
    focus: () => {
      if (Platform.OS !== "android") takeFocus(props);
    },
    blur: () => undefined,
  }));
  const preferred = props.hasTVPreferredFocus === true;
  useEffect(() => {
    // Only a change to true takes focus, as on the device.
    if (preferred && Platform.OS === "android") takeFocus(props);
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
