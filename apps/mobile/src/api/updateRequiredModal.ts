import type { ViewProps } from "react-native";

/**
 * "Update required" is modal (QM-119, Web-UX-Spec §8): while it shows, only its heading, text and
 * two buttons can be reached, by touch or by any screen reader. The root layout takes its props from
 * here. Plain module (types only from React Native) so it can be unit-tested.
 */

export const UPDATE_REQUIRED_TITLE = "Update required";

type ScreensBehindProps = Required<
  Pick<ViewProps, "collapsable" | "pointerEvents" | "importantForAccessibility" | "accessibilityElementsHidden">
> & {
  style: { flex: 1; display?: "none" };
  "aria-hidden"?: true;
};

/**
 * The view that holds every screen. While `covered`:
 * - `display: none` hides the views themselves (Android INVISIBLE, iOS hidden, web display:none),
 *   so no screen reader, accessibility dump or touch reaches them. Hiding from screen readers alone
 *   wasn't enough on Android: the screens stayed in the accessibility tree. Nothing is lost: Try
 *   again remounts the screens anyway, and the sign-in lives above them.
 * - each platform's own "hide from screen readers" switch is set as well.
 * `collapsable: false` keeps one native view in both states. Otherwise React Native flattens the
 * plain view away and creates it only when the props above appear, moving every screen to a new
 * parent at that moment.
 */
export function screensBehindProps(covered: boolean): ScreensBehindProps {
  if (!covered) {
    return {
      collapsable: false,
      style: { flex: 1 },
      pointerEvents: "auto",
      importantForAccessibility: "auto",
      accessibilityElementsHidden: false,
    };
  }
  return {
    collapsable: false,
    style: { flex: 1, display: "none" },
    pointerEvents: "none",
    importantForAccessibility: "no-hide-descendants", // Android (TalkBack)
    accessibilityElementsHidden: true, // iOS (VoiceOver)
    "aria-hidden": true, // web
  };
}

/** The Update required screen's own container: a modal dialog named by its heading. */
export const updateRequiredDialogProps = {
  accessibilityViewIsModal: true, // iOS: VoiceOver stays inside
  role: "dialog",
  "aria-modal": true, // web
  "aria-label": UPDATE_REQUIRED_TITLE,
} as const satisfies ViewProps;

/** The slow-server banner sits above every screen; while Update required shows it would be reachable. */
export function showsServerWakeBanner(updateRequiredShown: boolean): boolean {
  return !updateRequiredShown;
}
