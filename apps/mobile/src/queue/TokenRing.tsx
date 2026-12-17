import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { FocusGroup, Numeral } from "../ui/components";
import { colors, fonts, type } from "../ui/theme";
import { tokenRingLabel } from "./ticketLabels";

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

/**
 * The visitor's token inside a Q-Clock-style ring (QM-53, the screen's one bold element).
 * The teal arc shows how much of the wait is done (see ringProgress()). It animates only when
 * the user hasn't asked for reduced motion; screen readers get a text equivalent.
 */
export function TokenRing({
  tokenNumber,
  progress,
  aheadNow,
  size = 220,
}: {
  tokenNumber: number;
  progress: number;
  aheadNow: number;
  size?: number;
}) {
  const stroke = Math.round(size * 0.075);
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const [reduceMotion, setReduceMotion] = useState(false);
  const animated = useRef(new Animated.Value(progress)).current;

  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => mounted && setReduceMotion(v))
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  useEffect(() => {
    if (reduceMotion) {
      animated.setValue(progress);
      return;
    }
    Animated.timing(animated, {
      toValue: progress,
      duration: 700,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [progress, reduceMotion, animated]);

  const dashOffset = animated.interpolate({ inputRange: [0, 1], outputRange: [circumference, 0] });
  const percent = Math.round(progress * 100);
  // Without the count of people ahead: the row below reads it (QM-141).
  const spoken = tokenRingLabel({ tokenNumber, aheadNow, percent });

  return (
    <FocusGroup
      // Round, so the keyboard focus ring (QM-206) follows the circle.
      style={[styles.wrap, { width: size, height: size, borderRadius: size / 2 }]}
      accessibilityRole="progressbar"
      accessibilityLabel={spoken}
      accessibilityValue={{ min: 0, max: 100, now: percent }}
    >
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={colors.line} strokeWidth={stroke} fill="none" />
        <AnimatedCircle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={colors.teal}
          strokeWidth={stroke}
          strokeLinecap="round"
          fill="none"
          strokeDasharray={`${circumference} ${circumference}`}
          strokeDashoffset={dashOffset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </Svg>
      <Text style={styles.label}>Token</Text>
      <Numeral size={Math.round(size * 0.42)}>{tokenNumber}</Numeral>
    </FocusGroup>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", justifyContent: "center", alignSelf: "center" },
  label: { fontFamily: fonts.medium, fontSize: type.small, color: colors.muted },
});
