import { useEffect, useRef } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { useRevealInScreen } from "./components";

type RevealTarget = Parameters<ReturnType<typeof useRevealInScreen>>[0];

/**
 * Scrolls a form's first error into view after each failed submit (QM-96). Render it inside the
 * form's Screen, since the scrolling comes from there. `failure` counts failed submits, so the
 * same error shown again after another tap is brought back into view too. `target` returns the
 * block showing the first error (a whole field, or the form error above the button) and its text.
 *
 * The error texts are alerts keyed by `failure`, so web and Android announce them once per
 * failed submit. VoiceOver ignores those live regions, so on iOS the first error is announced here.
 */
export function RevealFirstError({
  failure,
  target,
}: {
  failure: number;
  target: () => { node: RevealTarget; message: string } | null;
}) {
  const reveal = useRevealInScreen();
  // Read the latest target when the effect runs, without re-running it on every render.
  const targetRef = useRef(target);
  targetRef.current = target;
  useEffect(() => {
    if (failure === 0) return;
    const first = targetRef.current();
    if (!first) return;
    reveal(first.node);
    if (Platform.OS === "ios" && first.message) AccessibilityInfo.announceForAccessibility(first.message);
  }, [failure, reveal]);
  return null;
}
