import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { Image } from "expo-image";
import * as Sentry from "@sentry/react-native";
import { supabase } from "@/lib/supabase";
import { identify, resetAnalytics } from "@/lib/analytics";
import { clearOptimisticLogItems } from "@/lib/calendarCache";
import { clearHomeSnapshot } from "@/lib/homeSnapshot";
import { clearCachedLedgers } from "@/lib/ledgerCache";
import { queryClient } from "@/lib/queryClient";

interface AuthState {
  loading: boolean;
  session: Session | null;
  user: User | null;
  signOut: () => Promise<void>;
}

const AuthCtx = createContext<AuthState | null>(null);

/** Cached health data and photos must not carry over to the next account. */
function clearLocalUserData(): void {
  queryClient.clear();
  clearOptimisticLogItems();
  void clearCachedLedgers();
  void clearHomeSnapshot();
  void Image.clearMemoryCache().catch(() => {});
  void Image.clearDiskCache().catch(() => {});
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    // If a stale token in AsyncStorage fails to refresh, getSession() rejects.
    // Wipe the session and continue booting rather than hanging on the loader.
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!mounted) return;
        setSession(data.session);
      })
      .catch(async () => {
        if (!mounted) return;
        await supabase.auth.signOut().catch(() => {});
        setSession(null);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (event === "SIGNED_OUT") clearLocalUserData();
      setSession(s);
    });
    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  // Keep PostHog's active-user identity synced with Supabase auth.
  // Previously identify() only ran once during onboarding, so a sign-
  // out → sign-in on the same device left all subsequent events tagged
  // to the first user (or anonymous after reset). Now re-identifies on
  // every session change and resets when the user signs out so
  // post-logout events don't leak into the prior profile.
  // Same for Sentry — without setUser, every production crash lands
  // in Sentry with no way to say which user hit it.
  useEffect(() => {
    const uid = session?.user?.id;
    if (uid) {
      identify(uid);
      Sentry.setUser({ id: uid });
    } else {
      resetAnalytics();
      Sentry.setUser(null);
    }
  }, [session?.user?.id]);

  const value: AuthState = {
    loading,
    session,
    user: session?.user ?? null,
    signOut: async () => {
      await supabase.auth.signOut();
    },
  };

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
