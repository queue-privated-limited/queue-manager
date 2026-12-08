/**
 * QM-94: what a screen reader is told about a Button, in both states.
 *
 * React Native's Android view manager builds a view's content description from its
 * accessibilityLabel plus "busy" while accessibilityState.busy is true, and writes it only when
 * that list is non-empty (BaseViewManager.updateViewContentDescription). A button without an
 * accessibilityLabel therefore got the description "busy" while loading, and when loading ended
 * the list was empty, so the stale "busy" stayed and replaced the button's name for TalkBack.
 *
 * The name and every state are therefore always set explicitly, never left undefined, so the
 * description is rewritten on every change.
 */
export type ButtonA11y = {
  accessibilityLabel: string;
  accessibilityState: { disabled: boolean; busy: boolean };
};

export function buttonA11y({
  label,
  accessibilityLabel,
  loading,
  loadingLabel,
  disabled,
}: {
  label: string;
  accessibilityLabel?: string;
  loading: boolean;
  loadingLabel?: string;
  disabled: boolean;
}): ButtonA11y {
  return {
    // An explicit name (per-row "Remove Asha") wins in both states, so loading never drops which
    // row it is; otherwise the name matches the visible text, "Saving..." while loading.
    accessibilityLabel: accessibilityLabel ?? (loading ? (loadingLabel ?? label) : label),
    accessibilityState: { disabled: disabled || loading, busy: loading },
  };
}
