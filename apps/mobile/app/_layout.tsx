import { useEffect } from "react";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as Linking from "expo-linking";
import * as SplashScreen from "expo-splash-screen";
import * as Sentry from "@sentry/react-native";
import { useFonts } from "expo-font";
import {
  Manrope_700Bold,
  Manrope_800ExtraBold,
} from "@expo-google-fonts/manrope";
import {
  InstrumentSans_400Regular,
  InstrumentSans_600SemiBold,
} from "@expo-google-fonts/instrument-sans";
import {
  IBMPlexMono_400Regular,
  IBMPlexMono_500Medium,
} from "@expo-google-fonts/ibm-plex-mono";
import {
  IBMPlexSansArabic_400Regular,
  IBMPlexSansArabic_500Medium,
  IBMPlexSansArabic_700Bold,
} from "@expo-google-fonts/ibm-plex-sans-arabic";
import { QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider } from "@/auth/AuthContext";
import { EntitlementProvider } from "@/lib/EntitlementContext";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { queryClient } from "@/lib/queryClient";
import { hydrateLocaleFromStorage } from "@/lib/i18n";
import { initAnalytics, track } from "@/lib/analytics";
import { handleInviteUrl } from "@/lib/referralInvite";
import { configureGoogleSignIn } from "@/lib/googleSignIn";

// Sentry.init runs at module-load time. Any throw here (invalid DSN,
// missing native side, transient linker issue) crashes the whole bundle
// before RN can render an error. Wrap defensively.
try {
  Sentry.init({
    dsn: process.env.EXPO_PUBLIC_SENTRY_DSN,
    // Keep tracing light on mobile — session-wide performance capture
    // on React Native is heavier than on web.
    tracesSampleRate: 0.1,
    // Attach stack traces to captureMessage calls (not just exceptions)
    // so breadcrumb-style logs are still debuggable.
    attachStacktrace: true,
    // Native iOS/Android crashes (bridge errors, memory issues, native
    // module panics) aren't caught by the JS runtime by default. This
    // flag wires the Sentry native binding to listen for them.
    enableNative: true,
    enabled: !!process.env.EXPO_PUBLIC_SENTRY_DSN,
  });
} catch {
  /* leave Sentry disabled rather than crash on launch */
}

SplashScreen.preventAutoHideAsync().catch(() => {});

function RootLayout() {
  const [loaded] = useFonts({
    Manrope_700Bold,
    Manrope_800ExtraBold,
    InstrumentSans_400Regular,
    InstrumentSans_600SemiBold,
    IBMPlexMono_400Regular,
    IBMPlexMono_500Medium,
    IBMPlexSansArabic_400Regular,
    IBMPlexSansArabic_500Medium,
    IBMPlexSansArabic_700Bold,
  });

  useEffect(() => {
    hydrateLocaleFromStorage();
    initAnalytics();
    // Configure the native Google Sign-In SDK once at boot. No-op when
    // the required EXPO_PUBLIC_GOOGLE_*_CLIENT_ID env vars aren't set —
    // login.tsx falls back to the WebBrowser OAuth path in that case
    // so sign-in keeps working while the Google Cloud setup lands.
    configureGoogleSignIn();
    track("app_opened");
    // Referral invite intake — both paths route to the same handler:
    //   • cold-start via universal link / custom scheme
    //   • warm URL event when the user taps a link with the app open
    Linking.getInitialURL()
      .then((url) => handleInviteUrl(url))
      .catch(() => {});
    const sub = Linking.addEventListener("url", ({ url }) => {
      void handleInviteUrl(url);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (loaded) SplashScreen.hideAsync().catch(() => {});
  }, [loaded]);

  if (!loaded) return null;

  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <EntitlementProvider>
            <StatusBar style="light" />
            <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: "#0b0d0b" },
                animation: "slide_from_right",
              }}
            />
          </EntitlementProvider>
        </AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default Sentry.wrap(RootLayout);
