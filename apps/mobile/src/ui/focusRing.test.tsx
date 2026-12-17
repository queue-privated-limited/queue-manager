/**
 * QM-206: on Android, keyboard focus (a hardware keyboard or switch access, TalkBack off) moved between
 * controls but nothing on screen showed which one had it. Android draws no focus highlight for React
 * Native views, so each shared control draws its own ring when it reports focus, and removes it on blur.
 * Web keeps the browser's own :focus-visible ring, so the shared controls draw none there.
 * QM-209: on a dark surface (inside DarkSurface) the ring is drawn light, so it stays visible there.
 */
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Platform, StyleSheet, Text, type ViewStyle } from "react-native";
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
    // The switch takes focus; the row around it, label included, draws the ring.
    target: () => screen.getByRole("switch", { name: "Text me when my turn is near" }).parent!,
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
