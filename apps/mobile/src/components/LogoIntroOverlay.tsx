import { useEffect, useState } from "react";
import { StyleSheet } from "react-native";
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";

/**
 * First-install logo intro overlay.
 *
 * Shown ONLY on the user's first launch, then flagged in AsyncStorage
 * (via the parent that owns the first-install check) and never again.
 * Rationale: SE7A is a daily utility — users open it multiple times a
 * day. A launch animation on every cold start taxes the main use case.
 * Once, on first install, buys the premium first-impression without
 * costing time on every subsequent open.
 *
 * Timeline (~1.4s total):
 *   0ms       logo scale 0.5, opacity 0, overlay opaque
 *   0–520ms   logo springs to scale 1.0, opacity 1 (fade + grow)
 *   520–920ms hold at final size
 *   920–1200ms overlay fades to 0 revealing home underneath
 *   1200ms    onDone fires so parent can unmount us + persist the flag
 *
 * The overlay's dark background exactly matches the native splash
 * backgroundColor (#13110D in app.json), so splash → overlay →
 * home reads as one continuous reveal rather than three separate
 * moments.
 */
export function LogoIntroOverlay({ onDone }: { onDone: () => void }) {
  const [mounted, setMounted] = useState(true);

  const logoScale = useSharedValue(0.5);
  const logoOpacity = useSharedValue(0);
  const overlayOpacity = useSharedValue(1);

  useEffect(() => {
    // Logo: grow + fade in on a spring, then hold.
    logoScale.value = withSpring(1, {
      damping: 14,
      stiffness: 120,
      mass: 1,
    });
    logoOpacity.value = withTiming(1, {
      duration: 520,
      easing: Easing.out(Easing.cubic),
    });

    // Overlay: hold, then fade out on top of the home screen.
    // The final withTiming call carries the runOnJS(onDone) callback
    // so the parent is notified precisely when the fade completes —
    // not before (ugly double-paint) and not later (dead frame).
    overlayOpacity.value = withDelay(
      920,
      withTiming(
        0,
        { duration: 280, easing: Easing.in(Easing.cubic) },
        (finished) => {
          if (finished) {
            runOnJS(setMounted)(false);
            runOnJS(onDone)();
          }
        }
      )
    );

    // The `logoOpacity` sequence is just here to also softly fade the
    // logo out alongside the overlay rather than it sitting rigidly
    // opaque while the dark background fades. Reads as more polished.
    logoOpacity.value = withSequence(
      withTiming(1, { duration: 520, easing: Easing.out(Easing.cubic) }),
      withDelay(400, withTiming(0, { duration: 280 }))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const overlayStyle = useAnimatedStyle(() => ({
    opacity: overlayOpacity.value,
  }));

  const logoStyle = useAnimatedStyle(() => ({
    opacity: logoOpacity.value,
    transform: [{ scale: logoScale.value }],
  }));

  if (!mounted) return null;

  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.overlay, overlayStyle]}
    >
      <Animated.Image
        source={require("../../assets/logo-intro.png")}
        style={[styles.logo, logoStyle]}
        resizeMode="contain"
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    // Match app.json splash.backgroundColor so splash → overlay is
    // visually seamless (no color jump between the two layers).
    backgroundColor: "#13110D",
    alignItems: "center",
    justifyContent: "center",
    // zIndex ensures the overlay sits above the tab bar + any sheets.
    zIndex: 9999,
    elevation: 9999,
  },
  logo: {
    width: 180,
    height: 180,
  },
});
