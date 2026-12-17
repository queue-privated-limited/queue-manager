/**
 * Where a control lands in Android's keyboard focus order, as far as the tree alone decides it (QM-201).
 *
 * React Native's renderer mounts a View's children inside it only when the View "forms a stacking
 * context" (ViewShadowNode::initialize in react-native/ReactCommon). A View that only paints, with a
 * background or a border and nothing else, still gets a native view, but its children are mounted
 * beside it, in the nearest ancestor that does form one. Android's Tab order (FocusFinder.sort) then
 * sorts those siblings into rows by their rectangles, and the painted box's rectangle spans everything
 * it holds, so the box and all its content make one row, read left to right. A full-width button at the
 * box's left edge comes before the content centred above it, and is skipped going on from there.
 *
 * The stand-in renders every View as a host "View" with its props, so the rule can be read off them.
 * It is the subset of the rule these screens use, not all of it: it knows only the props below, and
 * it can't see siblings that overlap without one holding the other, which takes layout. Where the
 * layout makes them overlap, as two columns side by side do (QM-204), nativeParent says whether they
 * are siblings at all: only views mounted in the same native view are sorted together.
 */
import { StyleSheet, type StyleProp, type ViewStyle } from "react-native";

type Node = { type: unknown; props: Record<string, unknown>; parent: Node | null };

type Style = Record<string, unknown>;
const flatten = (style: unknown): Style => (StyleSheet.flatten(style as StyleProp<ViewStyle>) ?? {}) as Style;

const BORDERS = ["borderWidth", "borderTopWidth", "borderBottomWidth", "borderLeftWidth", "borderRightWidth", "borderStartWidth", "borderEndWidth"];

/** The props the screens use that make React Native mount a View's children inside it. */
function formsStackingContext(props: Style, style: Style): boolean {
  return (
    props.collapsable === false ||
    props.accessible === true ||
    props.nativeID !== undefined ||
    (props.importantForAccessibility !== undefined && props.importantForAccessibility !== "auto") ||
    props.accessibilityElementsHidden === true ||
    props.accessibilityViewIsModal === true ||
    (style.opacity !== undefined && style.opacity !== 1) ||
    style.transform !== undefined ||
    style.overflow === "hidden"
  );
}

/** A View that paints but doesn't hold its children: a background or a border, and no stacking context. */
function paintsOnly(props: Style, style: Style): boolean {
  const paints =
    (style.backgroundColor !== undefined && style.backgroundColor !== "transparent") ||
    BORDERS.some((b) => typeof style[b] === "number" && (style[b] as number) > 0);
  return paints && !formsStackingContext(props, style);
}

/**
 * The painted boxes whose rectangle is sorted with `control` for keyboard focus: those between it and
 * the native view its children are mounted in. Empty when the control is ordered only among the
 * content of a box that holds it.
 */
export function boxesSortedWith(control: Node): string[] {
  const boxes: string[] = [];
  for (let node = control.parent; node; node = node.parent) {
    if (node.type !== "View") continue;
    const style = flatten(node.props.style);
    if (formsStackingContext(node.props, style)) break;
    if (paintsOnly(node.props, style)) boxes.push(JSON.stringify(style));
  }
  return boxes;
}

/**
 * The native view `node` is mounted in: its nearest ancestor View that forms a stacking context, or
 * null for the screen's root (QM-204). Android sorts the views mounted in one native view together,
 * by their rectangles, and reaches what each holds in that order, so two columns side by side keep
 * their own reading order only when each column's content is mounted in a native view of its own.
 */
export function nativeParent(node: Node): Node | null {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === "View" && formsStackingContext(parent.props, flatten(parent.props.style))) return parent;
  }
  return null;
}
