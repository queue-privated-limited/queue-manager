/** react-native-svg for screen tests (QM-184): plain host elements, aliased in vitest.config.mts. */
import { createElement, type ReactNode } from "react";

type Props = Record<string, unknown> & { children?: ReactNode };

export default function Svg(props: Props) {
  return createElement("RNSVGSvgView", props);
}

export function Circle(props: Props) {
  return createElement("RNSVGCircle", props);
}
