import { describe, expect, it } from "vitest";
import { screensBehindProps, showsServerWakeBanner, updateRequiredDialogProps } from "./updateRequiredModal";

// QM-119: while "Update required" shows, the screens under it stayed in the accessibility tree
// (a uiautomator dump listed "Try again", "Sign out" and the tabs), so TalkBack could reach them.
describe("screensBehindProps", () => {
  it("takes the screens out of view, touch and every screen reader while Update required covers them", () => {
    const props = screensBehindProps(true);
    // display: none hides the views natively (Android INVISIBLE, iOS hidden, web display:none), so no
    // reader, dump or touch reaches them on any platform.
    expect(props.style).toMatchObject({ flex: 1, display: "none" });
    expect(props.pointerEvents).toBe("none");
    // And each platform's own "hide from screen readers" switch, in case a view were still drawn.
    expect(props.importantForAccessibility).toBe("no-hide-descendants"); // Android
    expect(props.accessibilityElementsHidden).toBe(true); // iOS
    expect(props["aria-hidden"]).toBe(true); // web
  });

  it("leaves the screens as they are otherwise", () => {
    const props = screensBehindProps(false);
    expect(props.style).toEqual({ flex: 1 });
    expect(props.pointerEvents).toBe("auto");
    expect(props.importantForAccessibility).toBe("auto");
    expect(props.accessibilityElementsHidden).toBe(false);
    expect(props["aria-hidden"]).toBeUndefined();
  });

  it("always keeps its own native view, so covering the screens never moves them to a new parent", () => {
    // A plain flex:1 View is flattened away; the a11y props above would then add and remove a native
    // view around the navigator each time, re-parenting every screen.
    expect(screensBehindProps(true).collapsable).toBe(false);
    expect(screensBehindProps(false).collapsable).toBe(false);
  });
});

describe("updateRequiredDialogProps", () => {
  it("marks the screen as a modal dialog for VoiceOver and the web", () => {
    expect(updateRequiredDialogProps).toMatchObject({
      accessibilityViewIsModal: true, // iOS
      role: "dialog",
      "aria-modal": true, // web
      "aria-label": "Update required",
    });
  });
});

describe("showsServerWakeBanner", () => {
  it("drops the slow-server banner while Update required shows, so only the screen's own content is reachable", () => {
    expect(showsServerWakeBanner(true)).toBe(false);
    expect(showsServerWakeBanner(false)).toBe(true);
  });
});
