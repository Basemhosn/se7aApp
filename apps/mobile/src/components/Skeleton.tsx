import { useEffect, useRef } from "react";
import { Animated, StyleSheet, View } from "react-native";
import type { ViewStyle } from "react-native";
import { colors, radius as themeRadius } from "@/lib/theme";

// Pulse opacity oscillation lives on the native driver so a skeleton
// screen stays at 60fps even while the JS thread is busy hydrating the
// screen behind it. Shared across every skeleton so one shimmer cadence
// applies app-wide.
function usePulse() {
  const pulse = useRef(new Animated.Value(0.4)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.85,
          duration: 700,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.4,
          duration: 700,
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  return pulse;
}

export function Skeleton({
  width,
  height,
  radius = themeRadius.sm,
  style,
}: {
  width: number | string;
  height: number;
  radius?: number;
  style?: ViewStyle;
}) {
  const pulse = usePulse();
  return (
    <Animated.View
      style={[
        {
          width: width as number,
          height,
          borderRadius: radius,
          backgroundColor: colors.panel2,
          opacity: pulse,
        },
        style,
      ]}
    />
  );
}

// Common composition: image thumb on the left, two stacked lines on the
// right. Matches the shape of the Log tab's item row and the Home tab's
// meal row so swapping skeleton → data doesn't reflow.
export function SkeletonMealRow() {
  return (
    <View style={styles.row}>
      <Skeleton width={44} height={44} radius={10} />
      <View style={{ gap: 6, flex: 1 }}>
        <Skeleton width="60%" height={12} />
        <Skeleton width="40%" height={10} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
});
