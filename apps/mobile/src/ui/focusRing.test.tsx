/**
 * QM-206: on Android, keyboard focus (a hardware keyboard or switch access, TalkBack off) moved between
 * controls but nothing on screen showed which one had it. Android draws no focus highlight for React
 * Native views, so each shared control draws its own ring when it reports focus, and removes it on blur.
 * Web keeps the browser's own :focus-visible ring, so the shared controls draw none there.
 * QM-209: on a dark surface (inside DarkSurface) the ring is drawn light, so it stays visible there.
 */
import { useEffect, useState, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Platform, StyleSheet, Text, type ViewStyle } from "react-native";
import { keyboardFocus, TOP_OF_PAGE } from "../test/react-native.mjs";
import { Button, Chip, DarkSurface, FocusGroup, SwitchRow } from "./components";
import { TextLink } from "./TextLink";
import { colors, contrastRatio } from "./theme";

vi.mock("expo-router/react-navigation", async () => ({ HeaderHeightContext: (await import("react")).createContext(0) }));
// Link asChild: the child is what renders, with the link's press handling merged in.
vi.mock("expo-router", () => ({ Link: ({ children }: { children?: import("react").ReactNode }) => children }));

const ring = { outlineWidth: 2, outlineStyle: "solid", outlineColor: colors.ink, outlineOffset: 2 };

function styleOf(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as ViewStyle) ?? {};
}

function expectRing(element: { props: { style?: unknown } }) {
  expect(styleOf(element)).toMatchObject(ring);
}

function expectNoRing(element: { props: { style?: unknown } }) {
  expect(styleOf(element).outlineWidth ?? 0).toBe(0);
}

/** Each shared control, rendered alone, with the element that should draw the ring. */
type Instance = ReturnType<typeof screen.getByRole>;

const controls: { name: string; element: () => ReactElement; target: () => Instance; focusOn?: () => Instance }[] = [
  {
    name: "Button",
    element: () => <Button label="Leave queue" onPress={() => undefined} />,
    target: () => screen.getByRole("button", { name: "Leave queue" }),
  },
  {
    name: "Chip",
    element: () => <Chip label="Female" selected={false} onPress={() => undefined} />,
    target: () => screen.getByRole("radio", { name: "Female" }),
  },
  {
    name: "SwitchRow",
    element: () => (
      <SwitchRow value={false} onValueChange={() => undefined} accessibilityLabel="Text me when my turn is near">
        <Text>Text me when my turn is near</Text>
      </SwitchRow>
    ),
    // The switch takes focus; the row around it, label included, draws the ring. On Android the
    // native switch sends no focus events (QM-208), so there the row itself is the switch.
    target: () => screen.getByText("Text me when my turn is near").parent!,
    focusOn: () => screen.getByRole("switch", { name: "Text me when my turn is near" }),
  },
  {
    name: "FocusGroup (a queue row)",
    element: () => (
      <FocusGroup accessibilityLabel="Token 4, Asha">
        <Text>4</Text>
      </FocusGroup>
    ),
    target: () => screen.getByLabelText("Token 4, Asha"),
  },
  {
    name: "TextLink",
    element: () => <TextLink href="/privacy">Privacy policy</TextLink>,
    target: () => screen.getByRole("link", { name: "Privacy policy" }),
  },
];

describe("keyboard focus ring (QM-206)", () => {
  const os = Platform.OS;
  afterEach(() => {
    Platform.OS = os;
  });

  describe("on Android", () => {
    beforeEach(() => {
      Platform.OS = "android";
    });

    it.each(controls)("$name shows the ring while it has keyboard focus, and not after blur", async (control) => {
      await render(control.element());
      const focusTarget = () => (control.focusOn ?? control.target)();
      expectNoRing(control.target());

      await fireEvent(focusTarget(), "focus");
      expectRing(control.target());

      await fireEvent(focusTarget(), "blur");
      expectNoRing(control.target());
    });

    /**
     * QM-208: Android's native Switch takes keyboard focus but never reports it, because React Native's
     * ReactSwitchManager.addEventEmitters doesn't call BaseViewManager's, which attaches the listener
     * that sends focus and blur to JS. The stand-in Switch here can't show that (fireEvent finds the
     * onFocus a caller passed it), so this checks the structure instead: no native switch takes a
     * keyboard stop on Android, and the one stop, the row, is a view, which does report focus.
     */
    it("SwitchRow takes keyboard focus on a view that reports it, not on the native Switch (QM-208)", async () => {
      const onValueChange = vi.fn();
      await render(
        <SwitchRow value={false} onValueChange={onValueChange} accessibilityLabel="Visitor agrees to turn alerts by SMS">
          <Text>Visitor agrees to turn alerts by SMS</Text>
        </SwitchRow>,
      );
      expect(JSON.stringify(screen.toJSON())).not.toContain('"type":"RCTSwitch"');
      // getByRole also fails if there are two.
      const stop = screen.getByRole("switch", { name: "Visitor agrees to turn alerts by SMS" });
      expect(stop.type).toBe("View");
      expect(stop).toBe(screen.getByText("Visitor agrees to turn alerts by SMS").parent);
      expect(stop.props.accessibilityState).toMatchObject({ checked: false });

      // Enter or Space on the focused row is a click, which Pressable reports as a press.
      await fireEvent.press(stop);
      expect(onValueChange).toHaveBeenCalledWith(true);
    });

    it("SwitchRow on Android turns an on switch off, keeps its hint, and ignores presses while disabled (QM-208)", async () => {
      const onValueChange = vi.fn();
      const row = (disabled: boolean) => (
        <SwitchRow value onValueChange={onValueChange} disabled={disabled} accessibilityLabel="Alerts" accessibilityHint="By SMS">
          <Text>Alerts</Text>
        </SwitchRow>
      );
      await render(row(false));
      const stop = screen.getByRole("switch", { name: "Alerts" });
      expect(stop.props.accessibilityState).toMatchObject({ checked: true });
      expect(stop.props.accessibilityHint).toBe("By SMS");
      await fireEvent.press(stop);
      expect(onValueChange).toHaveBeenCalledWith(false);

      onValueChange.mockClear();
      await screen.rerender(row(true));
      expect(screen.getByRole("switch", { name: "Alerts" }).props.accessibilityState).toMatchObject({ disabled: true });
      await fireEvent.press(screen.getByRole("switch", { name: "Alerts" }));
      expect(onValueChange).not.toHaveBeenCalled();
    });

    // QM-209: the ink ring vanished on ink, around Call next on the desk's dark Up next card. Inside
    // a DarkSurface the ring is drawn light, and keeps WCAG 1.4.11's 3:1 against the ink behind it.
    it.each(controls)("$name on a dark surface draws a ring with at least 3:1 against it", async (control) => {
      const surface = colors.ink;
      await render(<DarkSurface>{control.element()}</DarkSurface>);
      await fireEvent((control.focusOn ?? control.target)(), "focus");
      const { outlineWidth, outlineColor } = styleOf(control.target());
      expect(outlineWidth).toBe(2);
      expect(contrastRatio(String(outlineColor), surface)).toBeGreaterThanOrEqual(3);
    });

    it("draws the ink ring, at least 3:1, outside a dark surface", async () => {
      await render(<Button label="Join queue" onPress={() => undefined} />);
      await fireEvent(screen.getByRole("button", { name: "Join queue" }), "focus");
      const { outlineColor } = styleOf(screen.getByRole("button", { name: "Join queue" }));
      for (const surface of [colors.surface, colors.paper]) {
        expect(contrastRatio(String(outlineColor), surface)).toBeGreaterThanOrEqual(3);
      }
    });

    it("goes back to the ink ring in a light box inside a dark one", async () => {
      await render(
        <DarkSurface>
          <DarkSurface dark={false}>
            <Button label="Keep token 2" variant="secondary" onPress={() => undefined} />
          </DarkSurface>
        </DarkSurface>,
      );
      await fireEvent(screen.getByRole("button", { name: "Keep token 2" }), "focus");
      expectRing(screen.getByRole("button", { name: "Keep token 2" }));
    });

    it("keeps a caller's own style beside the ring", async () => {
      await render(<Button label="Refresh" variant="secondary" onPress={() => undefined} style={{ marginTop: 8 }} />);
      await fireEvent(screen.getByRole("button", { name: "Refresh" }), "focus");
      expect(styleOf(screen.getByRole("button", { name: "Refresh" }))).toMatchObject({ ...ring, marginTop: 8 });
    });
  });

  describe("on the web", () => {
    beforeEach(() => {
      Platform.OS = "web";
    });

    it.each(controls)("$name leaves the ring to the browser's :focus-visible", async (control) => {
      await render(control.element());
      await fireEvent((control.focusOn ?? control.target)(), "focus");
      expectNoRing(control.target());
    });

    it.each(controls)("$name draws no ring on a dark surface either", async (control) => {
      await render(<DarkSurface>{control.element()}</DarkSurface>);
      await fireEvent((control.focusOn ?? control.target)(), "focus");
      expectNoRing(control.target());
    });
  });
});

/**
 * QM-210: a screen moves keyboard focus to a Button, such as the desk's Undo after a No-show. Android's
 * ref.focus() does nothing for a view that isn't a text input, so there the button asks for focus with
 * hasTVPreferredFocus, which takes it when it turns true; elsewhere it calls ref.focus().
 */
describe("Button takeFocus (QM-210)", () => {
  const os = Platform.OS;
  afterEach(() => {
    Platform.OS = os;
  });

  it.each(["android", "web"] as const)("on %s, takes keyboard focus each time takeFocus turns true", async (platform) => {
    Platform.OS = platform;
    const onFocus = vi.fn();
    const undo = (takeFocus: boolean) => (
      <Button label="Undo" onPress={() => undefined} takeFocus={takeFocus} onFocus={onFocus} />
    );
    await render(undo(false));
    expect(onFocus).not.toHaveBeenCalled();

    await screen.rerender(undo(true));
    expect(onFocus).toHaveBeenCalledTimes(1);
    await screen.rerender(undo(true));
    expect(onFocus).toHaveBeenCalledTimes(1);

    // Focus moves on, then comes back: a control that already has focus is sent no event.
    await fireEvent(screen.getByRole("button", { name: "Undo" }), "blur");
    await screen.rerender(undo(false));
    await screen.rerender(undo(true));
    expect(onFocus).toHaveBeenCalledTimes(2);
  });
});

/**
 * QM-210: a screen moves focus as the control that had it goes, so an Enter meant for that control can land
 * on the next one. Native clicks carry no touches; a browser's have detail 0 from a key, 1 or more from a pointer.
 */
describe("Button just given focus by its screen (QM-210)", () => {
  const os = Platform.OS;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    Platform.OS = os;
  });
  const start = () => screen.getByRole("button", { name: "Start" });

  describe.each([
    ["android", {}, { touches: [] }],
    ["web", { detail: 0 }, { detail: 1 }],
  ] as const)("on %s", (platform, key, pointer) => {
    const press = (nativeEvent: object) => fireEvent(start(), "press", { nativeEvent });
    async function moved(props: { pressAtOnce?: boolean } = {}) {
      Platform.OS = platform;
      const onPress = vi.fn();
      const button = (takeFocus: boolean) => <Button label="Start" onPress={onPress} takeFocus={takeFocus} {...props} />;
      await render(button(false));
      await screen.rerender(button(true));
      await screen.rerender(button(false));
      expect(keyboardFocus()).toBe("Start");
      return onPress;
    }

    it("refuses a key for a second, then takes it", async () => {
      const onPress = await moved();
      vi.advanceTimersByTime(900);
      await press(key);
      expect(onPress).not.toHaveBeenCalled();
      vi.advanceTimersByTime(100);
      await press(key);
      expect(onPress).toHaveBeenCalledTimes(1);
    });

    it("never refuses a tap or click", async () => {
      const onPress = await moved();
      await press(pointer);
      expect(onPress).toHaveBeenCalledTimes(1);
    });

    it("takes a key at once with pressAtOnce, and after the operator left and came back", async () => {
      const undo = await moved({ pressAtOnce: true });
      await press(key);
      expect(undo).toHaveBeenCalledTimes(1);
      await screen.unmount();

      const onPress = await moved();
      await fireEvent(start(), "blur");
      await fireEvent(start(), "focus");
      await press(key);
      expect(onPress).toHaveBeenCalledTimes(1);
    });
  });

  // Android may first focus a control of its own choice, whose event ends the screen's request.
  it("on android, refuses a key even when takeFocus ended before the focus event came", async () => {
    Platform.OS = "android";
    const onPress = vi.fn();
    function Desk({ move }: { move: boolean }) {
      const [ended, setEnded] = useState(false);
      useEffect(() => setEnded(move), [move]);
      return <Button label="Start" onPress={onPress} takeFocus={move && !ended} />;
    }
    await render(<Desk move={false} />);
    await screen.rerender(<Desk move />);
    expect(keyboardFocus()).toBe("Start");
    await fireEvent(start(), "press", { nativeEvent: {} });
    expect(onPress).not.toHaveBeenCalled();
  });

  it("on android, takes a key at once after a Tab long after a request that never got focus", async () => {
    Platform.OS = "android";
    const onPress = vi.fn();
    const button = (takeFocus: boolean) => <Button label="Start" onPress={onPress} takeFocus={takeFocus} disabled={takeFocus} />;
    await render(button(false));
    await screen.rerender(button(true));
    await screen.rerender(button(false));
    vi.advanceTimersByTime(1000);
    await fireEvent(start(), "focus");
    await fireEvent(start(), "press", { nativeEvent: {} });
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("on android, takes a key when the clock was set back after focus moved", async () => {
    Platform.OS = "android";
    const onPress = vi.fn();
    const button = (takeFocus: boolean) => <Button label="Start" onPress={onPress} takeFocus={takeFocus} />;
    await render(button(false));
    await screen.rerender(button(true));
    vi.setSystemTime(Date.now() - 60_000);
    await fireEvent(start(), "press", { nativeEvent: {} });
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  // A browser clicks the focused button again for each repeat of a held Enter. Android clicks on release.
  it.each([
    ["Enter", true, true],
    [" ", true, true],
    ["Enter", false, false],
    ["Tab", true, false],
  ])("on the web, for the key %j with repeat %s, cancels the press: %s", async (key, repeat, cancelled) => {
    Platform.OS = "web";
    await render(<Button label="Start" onPress={() => undefined} />);
    const preventDefault = vi.fn();
    await fireEvent(start(), "keyDown", { nativeEvent: { key, repeat }, key, repeat, preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(cancelled ? 1 : 0);
  });
});

/**
 * QM-210: Android moves keyboard focus off a view when it is disabled, to the first control on the page,
 * and gives none to a disabled view. So a button that works on its press stays enabled there, and
 * refuses presses itself; only a button that is unavailable is disabled.
 */
describe("Button while it works (QM-210)", () => {
  const os = Platform.OS;
  afterEach(() => {
    Platform.OS = os;
  });

  it.each(["loading", "busy"] as const)("on Android, keeps keyboard focus while %s, and ignores presses", async (prop) => {
    Platform.OS = "android";
    const onPress = vi.fn();
    const save = (working: boolean) => <Button label="Save" onPress={onPress} {...{ [prop]: working }} />;
    await render(save(false));
    await fireEvent(screen.getByRole("button", { name: "Save" }), "focus");
    await screen.rerender(save(true));
    expect(keyboardFocus()).toBe("Save");
    expectRing(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState).toEqual({ disabled: false, busy: true });
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(onPress).not.toHaveBeenCalled();

    await screen.rerender(save(false));
    expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState).toEqual({ disabled: false, busy: false });
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("on Android, takes focus while loading", async () => {
    Platform.OS = "android";
    const undo = (takeFocus: boolean) => <Button label="Undo" onPress={() => undefined} loading takeFocus={takeFocus} />;
    await render(undo(false));
    await screen.rerender(undo(true));
    expect(keyboardFocus()).toBe("Undo");
  });

  it("on Android, is still disabled, and loses focus, when it is unavailable", async () => {
    Platform.OS = "android";
    const resend = (disabled: boolean) => <Button label="Resend" onPress={() => undefined} disabled={disabled} />;
    await render(resend(false));
    await fireEvent(screen.getByRole("button", { name: "Resend" }), "focus");
    await screen.rerender(resend(true));
    expect(screen.getByRole("button", { name: "Resend" }).props.accessibilityState).toEqual({ disabled: true, busy: false });
    expect(keyboardFocus()).toBe(TOP_OF_PAGE);
  });

  it.each([
    ["web", "loading", { disabled: true, busy: true }],
    ["web", "busy", { disabled: true, busy: false }],
    ["ios", "loading", { disabled: true, busy: true }],
    ["ios", "busy", { disabled: true, busy: false }],
  ] as const)("on %s, is disabled while %s, as before", async (platform, prop, state) => {
    Platform.OS = platform;
    const onPress = vi.fn();
    await render(<Button label="Save" onPress={onPress} {...{ [prop]: true }} />);
    expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState).toEqual(state);
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(onPress).not.toHaveBeenCalled();
  });
});

/** QM-235: a switch that saves its own change is busy, not unavailable, so on Android it stays enabled too. */
describe("SwitchRow while it works (QM-235)", () => {
  const os = Platform.OS;
  afterEach(() => {
    Platform.OS = os;
  });
  const onValueChange = vi.fn();
  const row = (busy: boolean) => (
    <SwitchRow value={false} onValueChange={onValueChange} accessibilityLabel="Alerts" {...{ busy }}>
      <Text>Alerts</Text>
    </SwitchRow>
  );
  const stop = () => screen.getByRole("switch", { name: "Alerts" });
  beforeEach(() => onValueChange.mockClear());

  it("on Android, keeps keyboard focus while busy, and ignores presses", async () => {
    Platform.OS = "android";
    await render(row(false));
    await fireEvent(stop(), "focus");
    await screen.rerender(row(true));
    expect(keyboardFocus()).toBe("Alerts");
    expectRing(stop());
    expect(stop().props.accessibilityState).toEqual({ checked: false, disabled: false, busy: true });
    await fireEvent.press(stop());
    expect(onValueChange).not.toHaveBeenCalled();

    await screen.rerender(row(false));
    expect(stop().props.accessibilityState).toEqual({ checked: false, disabled: false, busy: false });
    await fireEvent.press(stop());
    expect(onValueChange).toHaveBeenCalledWith(true);
  });

  it.each(["web", "ios"] as const)("on %s, is disabled while busy", async (platform) => {
    Platform.OS = platform;
    await render(row(true));
    expect(stop().props.disabled).toBe(true);
  });
});
