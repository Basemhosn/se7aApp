import { Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import * as haptics from "@/lib/haptics";
import { colors } from "@/lib/theme";

/**
 * Floating pill tab bar.
 *
 * Replaces the default edge-to-edge tab bar with a capsule that
 * floats above the bottom safe-area inset. Visual pattern matches
 * the modern iOS style (Cal.ai, Taskr, Linear iOS) — a dark pill
 * with the active tab highlighted by a gold-tinted circle behind
 * the icon.
 *
 * Icons are hardcoded here rather than read from descriptors so the
 * bar can stay a pure presentational component. Keep the ICONS map
 * in sync with the Tabs.Screen routes in (tabs)/_layout.tsx.
 *
 * Why no labels: the pill is intentionally compact. Icons are
 * accessible via the Ionicons glyphs that already carry semantic
 * meaning, and dropping labels keeps the bar visually quiet (which
 * is the whole point of the floating pattern). Accessibility is
 * preserved through accessibilityLabel on each Pressable.
 */

// Route name → icon mapping. If (tabs)/_layout.tsx adds a route,
// add a matching entry here or it'll render a fallback square icon.
const ICONS: Record<
  string,
  { active: keyof typeof Ionicons.glyphMap; inactive: keyof typeof Ionicons.glyphMap }
> = {
  index: { active: "home", inactive: "home-outline" },
  progress: { active: "stats-chart", inactive: "stats-chart-outline" },
  log: { active: "add-circle", inactive: "add-circle-outline" },
  coach: { active: "chatbubble", inactive: "chatbubble-outline" },
  more: { active: "grid", inactive: "grid-outline" },
};

const ACCESSIBILITY_LABELS: Record<string, string> = {
  index: "Home tab",
  progress: "Progress tab",
  log: "Log tab",
  coach: "Coach tab",
  more: "More tab",
};

export function FloatingTabBar({
  state,
  descriptors,
  navigation,
}: BottomTabBarProps) {
  const insets = useSafeAreaInsets();

  // Bottom offset: safe area inset + a small nudge so the pill doesn't
  // sit flush against the home indicator. 8-12pt keeps it readable and
  // tappable without looking like it's floating in dead space.
  const bottomOffset = Math.max(insets.bottom, 8) + 4;

  return (
    <View
      style={[styles.wrap, { bottom: bottomOffset }]}
      pointerEvents="box-none"
    >
      <View style={styles.pill}>
        {state.routes.map((route, index) => {
          const { options } = descriptors[route.key] ?? { options: {} };
          // Routes with href:null (e.g. calendar) opt out of the tab
          // bar at the Tabs.Screen level — React Navigation filters
          // those from state.routes already. But if a future route
          // sets tabBarItemStyle: { display: "none" }, honor it.
          if (
            (options as { tabBarItemStyle?: { display?: string } })
              .tabBarItemStyle?.display === "none"
          ) {
            return null;
          }

          const icons = ICONS[route.name];
          const isFocused = state.index === index;

          const onPress = () => {
            const event = navigation.emit({
              type: "tabPress",
              target: route.key,
              canPreventDefault: true,
            });
            if (!isFocused && !event.defaultPrevented) {
              haptics.tap();
              // Route params are passed opaquely — React Navigation's
              // navigate() typing wants a named-screen union which we
              // can't construct generically in a custom tab bar. Cast
              // the whole call once rather than per-arg.
              (navigation.navigate as (name: string, params?: object) => void)(
                route.name,
                route.params
              );
            }
          };

          const onLongPress = () => {
            navigation.emit({
              type: "tabLongPress",
              target: route.key,
            });
          };

          return (
            <Pressable
              key={route.key}
              onPress={onPress}
              onLongPress={onLongPress}
              accessibilityRole="button"
              accessibilityState={isFocused ? { selected: true } : {}}
              accessibilityLabel={
                ACCESSIBILITY_LABELS[route.name] ?? route.name
              }
              style={styles.item}
              hitSlop={8}
            >
              <View style={[styles.iconSlot, isFocused && styles.iconSlotActive]}>
                {icons ? (
                  <Ionicons
                    name={isFocused ? icons.active : icons.inactive}
                    size={22}
                    color={isFocused ? colors.gold : colors.dim}
                  />
                ) : (
                  <View style={styles.fallbackIcon} />
                )}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "center",
  },
  pill: {
    flexDirection: "row",
    backgroundColor: colors.panel,
    borderRadius: 32,
    borderWidth: 1,
    borderColor: colors.line,
    paddingVertical: 8,
    paddingHorizontal: 10,
    // Subtle lift so the pill reads as above the content without a
    // heavy drop shadow (which would look dated).
    shadowColor: "#000",
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
    // Full width minus horizontal margin, split evenly among items.
    alignSelf: "stretch",
    justifyContent: "space-between",
  },
  item: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 4,
  },
  iconSlot: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  iconSlotActive: {
    // Gold at ~15% alpha — reads as a gentle wash, not a hard chip.
    backgroundColor: "rgba(246,183,60,0.14)",
  },
  fallbackIcon: {
    width: 20,
    height: 20,
    borderRadius: 4,
    backgroundColor: colors.dim,
  },
});
