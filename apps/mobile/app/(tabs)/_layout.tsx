import { ActivityIndicator, View } from "react-native";
import { Redirect, Tabs } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/AuthContext";
import { useAutoAttachInvite } from "@/lib/useAutoAttachInvite";
import { FloatingTabBar } from "@/components/FloatingTabBar";
import { colors } from "@/lib/theme";

export default function TabsLayout() {
  const { user, loading } = useAuth();
  const { t } = useTranslation();
  // Silent attach for referral codes that arrived via universal link
  // while the user was signed out. Runs at most once per session and
  // is a no-op if no code is stashed or the user isn't eligible.
  useAutoAttachInvite();

  if (loading) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: colors.bg,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <ActivityIndicator color={colors.gold} />
      </View>
    );
  }
  if (!user) return <Redirect href="/landing" />;

  return (
    <Tabs
      // Custom floating pill tab bar — all visual config lives in
      // FloatingTabBar.tsx. The Tabs.Screen `tabBarIcon` options
      // below are kept for accessibility/testing surfaces that may
      // read them, but the pill bar hardcodes its own icon mapping.
      tabBar={(props) => <FloatingTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        // Freeze inactive tabs so their effects/intervals don't eat
        // frames while the user is on another tab. Each tab in SE7A
        // owns its own network path (home → ledger + 7 side reads,
        // progress → 7 useQuery hooks, coach → chat stream). Without
        // this, a blurred tab keeps reacting to context updates and
        // competing for the UI thread.
        freezeOnBlur: true,
        tabBarActiveTintColor: colors.gold,
        tabBarInactiveTintColor: colors.dim,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t("tabs.home"),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="home-outline" size={size} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="progress"
        options={{
          title: t("tabs.progress"),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="stats-chart-outline" size={size} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="log"
        options={{
          title: t("tabs.log"),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="add-circle-outline" size={size} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="coach"
        options={{
          title: t("tabs.coach"),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="chatbubble-outline" size={size} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="more"
        options={{
          title: t("tabs.more"),
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="grid-outline" size={size} color={color} />
          ),
        }}
      />
      {/* Calendar route stays reachable via router.push('/calendar')
          from Home + Progress; not surfaced as a tab. */}
      <Tabs.Screen
        name="calendar"
        options={{
          href: null,
        }}
      />
    </Tabs>
  );
}
