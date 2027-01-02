import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  Dimensions,
  FlatList,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Image } from "expo-image";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { CalorieRing } from "@/components/CalorieRing";
import { Wordmark } from "@/components/Wordmark";
import { OnboardingChecklist } from "@/components/OnboardingChecklist";
import { HealthScorePill } from "@/components/HealthScorePill";
import { scoreDay } from "@/lib/healthScore";
import { QuickLogFab } from "@/components/QuickLogFab";
import { SleepCard } from "@/components/SleepCard";
import { api } from "@/lib/api";
import {
  clearOptimisticLogItems,
  markDayDirty,
  peekOptimisticLogItems,
} from "@/lib/calendarCache";
import { useRamadan, useRamadanScheduling } from "@/lib/useRamadan";
import { supabase } from "@/lib/supabase";
import * as HK from "@/lib/healthkit";
import { useAuth } from "@/auth/AuthContext";
import { useEntitlement } from "@/lib/EntitlementContext";
import { usePushRegistration } from "@/lib/usePushRegistration";
import { rescheduleWeeklyRituals } from "@/lib/weeklyRitualScheduler";
import { useNotificationDeepLinks } from "@/lib/useNotificationDeepLinks";
import {
  syncHealthNow,
  syncTodayHealthNow,
  useHealthSync,
} from "@/lib/useHealthSync";
import { showHealthSyncResult } from "@/lib/healthSyncAlert";
import { MealDetailSheet } from "@/components/MealDetailSheet";
import { useWidgetToken } from "@/lib/useWidgetToken";
import type { LedgerDayResponse, MealItemRow, MealSlot, Profile } from "@/types";
import { SLOTS, SLOT_META } from "@/lib/slot";
import {
  type PendingScan,
  reconcileFromServer as reconcileScansFromServer,
  removeScan as removeScanFromStore,
  subscribeScans,
} from "@/lib/scanStore";
import * as haptics from "@/lib/haptics";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { restoreHomeSnapshot, saveHomeSnapshot } from "@/lib/homeSnapshot";
import { localDayIso, readCachedLedger, writeCachedLedger } from "@/lib/ledgerCache";
import { photoSource } from "@/lib/photoSource";
import {
  homeKeys,
  useCardioToday,
  useDayStatus,
  useFastingCurrent,
  useReportMeta,
  useSleepToday,
  useStreak,
  useWaterToday,
  type CardioTodayResponse,
  type DayStatusResponse,
  type FastingActiveResponse,
  type SleepTodayResponse,
  type StreakResponse,
  type WaterTodayResponse,
} from "@/queries/home";
import { queryClient } from "@/lib/queryClient";
import { colors, font, radius, spacing } from "@/lib/theme";

// Module-level warm cache for macroMode. AsyncStorage is async, so a
// naive useEffect read paints the default "remaining" for one frame
// then swaps. Warming at module load means subsequent Home remounts
// (tab switches, re-renders) get the stored value synchronously. First
// cold open still flashes once until MMKV replaces AsyncStorage.
let macroModeWarm: "remaining" | "eaten" | null = null;
AsyncStorage.getItem("home.macroMode")
  .then((v) => {
    if (v === "eaten" || v === "remaining") macroModeWarm = v;
  })
  .catch(() => {});

/**
 * Home tab — Cal.ai-inspired swipeable pager (2026-09-03 revamp).
 *
 * Replaced the previous ~18-widget vertical stack with three
 * horizontally-paged metric views (Nutrition / Wellness / Activity).
 * All prior widgets survived — they moved to whichever page they
 * belong to, or to header pills, or to the footer below the meals
 * list. Nothing was removed.
 *
 * Layout:
 *   [ SE7A · pills · streak · avatar ]           header row
 *   [ Ramadan banner (active only) ]
 *   [ 7-day date strip ]
 *   [ day-status chip (lift/rest/planned) ]
 *   [ swipeable pager: Nutrition / Wellness / Activity ]
 *   [ dot indicator ]
 *   [ Today's meals — 4 slots, collapsible ]
 *   [ Report card + Wrapped card ]
 *   [ Streak card ]
 *   FAB (unchanged 7 quick-log actions)
 */

// Response types + query hooks for the secondary Home endpoints live
// in src/queries/home.ts. Ledger + profile remain inline below because
// their optimistic-merge logic isn't a clean useQuery fit yet.

const SCREEN_WIDTH = Dimensions.get("window").width;
const SWIPE_THRESHOLD = 60;

// ────────────────────────────────────────────────────────────────────
// Component

export default function Home() {
  const { user } = useAuth();
  // The user object is replaced on every token refresh. Depend on the id so
  // that doesn't reload the screen.
  const userId = user?.id;
  const { ent, loading: entLoading } = useEntitlement();
  const { t, i18n } = useTranslation();
  const isArabic = i18n.language === "ar";
  // Until the plan is first known, don't show a Pro user the "Free" pill.
  const entKnown = useRef(false);
  if (!entLoading) entKnown.current = true;
  const isPro = ent.is_pro || !entKnown.current;
  usePushRegistration();
  useNotificationDeepLinks();
  useHealthSync(user?.id);
  useWidgetToken(user?.id);
  const { status: ramadan } = useRamadan();
  useRamadanScheduling(ramadan);

  const [anniversary, setAnniversary] = useState<
    "anniv_30d" | "anniv_60d" | "anniv_90d" | null
  >(null);

  const [profile, setProfile] = useState<Profile | null>(null);
  const [ledger, setLedger] = useState<LedgerDayResponse | null>(null);
  const [viewOffset, setViewOffset] = useState(0);
  // Live HealthKit read for today. The server-side `daily_activity`
  // table only updates when useHealthSync fires (once per session + on
  // pull-to-refresh), so it lags Apple Health's live number by minutes
  // to hours. Reading HK directly here means today's steps + burned
  // match Health.app exactly without waiting for a sync round-trip.
  const [healthSyncing, setHealthSyncing] = useState(false);
  const [liveToday, setLiveToday] = useState<{
    steps: number;
    activeKcal: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [pageIndex, setPageIndex] = useState(0);
  const [expandedSlots, setExpandedSlots] = useState<Set<string>>(new Set());
  const [streakSheetOpen, setStreakSheetOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingScans, setPendingScans] = useState<PendingScan[]>([]);
  // Array shape so a plate-scan group opens with ALL its items
  // visible in the detail sheet, not just the first one. For
  // non-plate rows (manual, barcode, voice) the array has length 1
  // and the sheet renders the same single-item view as before.
  const [selectedMeal, setSelectedMeal] = useState<MealItemRow[] | null>(null);
  // Toggles the ring + macro tiles between "remaining" (default — SE7A
  // tradition, matches honest-ranges "what you have left") and "eaten".
  // Persisted so the user's preference survives tab switches + relaunches.
  const [macroMode, setMacroMode] = useState<"remaining" | "eaten">(
    () => macroModeWarm ?? "remaining"
  );
  useEffect(() => {
    if (macroModeWarm != null) return;
    AsyncStorage.getItem("home.macroMode").then((v) => {
      if (v === "eaten" || v === "remaining") {
        macroModeWarm = v;
        setMacroMode(v);
      }
    });
  }, []);
  // Paint the last-known ledger from AsyncStorage before any network
  // fetch completes. Cold-opens show the ring + meal list in the first
  // frame instead of a loading spinner — huge perceived-speed win. The
  // real fetch (load()) overwrites this shortly after if it differs.
  // Only applies to the currently-viewed date; past-day navigation
  // does its own cache read via the date-change effect below.
  const toggleMacroMode = useCallback(() => {
    setMacroMode((prev) => {
      const next = prev === "remaining" ? "eaten" : "remaining";
      macroModeWarm = next;
      AsyncStorage.setItem("home.macroMode", next).catch(() => {});
      haptics.selection();
      return next;
    });
  }, []);

  // "Add burned calories to target" toggle. Backed by
  // profile.add_cardio_to_target so the choice follows the user across
  // devices and surfaces (coach already reads this flag too). Optimistic
  // update so the ring moves on tap; server call races in background.
  const toggleCardioAdd = useCallback(async () => {
    const next = !profile?.add_cardio_to_target;
    setProfile((p) => (p ? { ...p, add_cardio_to_target: next } : p));
    haptics.selection();
    try {
      await api("/api/profile/prefs", {
        method: "POST",
        body: JSON.stringify({ add_cardio_to_target: next }),
      });
    } catch {
      // Roll back on failure so the ring doesn't disagree with the server.
      setProfile((p) => (p ? { ...p, add_cardio_to_target: !next } : p));
    }
  }, [profile?.add_cardio_to_target]);

  // Subscribe to the async scan store so the "Recently uploaded" card
  // reflects in-flight scans without needing a screen refresh.
  useEffect(() => {
    return subscribeScans(setPendingScans);
  }, []);

  // Reconcile pending scans when the app comes back to foreground —
  // covers the case where a scan-ready push arrived while the app was
  // fully backgrounded and iOS didn't fire our foreground listener.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void reconcileScansFromServer();
      }
    });
    return () => sub.remove();
  }, []);

  // Fallback polling for any scan still in flight — safety net for
  // when the push notification is dropped (no permission, offline,
  // OS-level suppression). Reconciles server-side status every 2.5s
  // until nothing's pending. The reconcile itself is a no-op when
  // the list is empty, so this stays cheap.
  const hasPending = pendingScans.some(
    (s) => s.status === "uploading" || s.status === "analyzing"
  );
  useEffect(() => {
    if (!hasPending) return;
    const id = setInterval(() => {
      void reconcileScansFromServer();
    }, 2500);
    return () => clearInterval(id);
  }, [hasPending]);

  // Today's date, so that the screen moves on when the app is reopened
  // after midnight.
  const [todayIso, setTodayIso] = useState(() => localDayIso(0));
  const viewDateIso = useMemo(
    () => localDayIso(viewOffset),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [viewOffset, todayIso]
  );
  const viewDateRef = useRef(viewDateIso);
  viewDateRef.current = viewDateIso;
  // The day whose server ledger is on screen; a cached copy that is read
  // late must not replace it.
  const serverLedgerDate = useRef<string | null>(null);
  const isToday = viewOffset === 0;
  const dateStrip = useMemo(
    () => buildDateStrip(viewOffset),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [viewOffset, todayIso]
  );

  // ── Secondary endpoint hooks ─────────────────────────────────────
  // React Query caches each of these across unmounts (10 min), so
  // tab-switching no longer refetches from scratch. All seven run in
  // parallel when `user` is present; each updates its own slice of UI
  // as it resolves. The useQuery `data` is nullable (loading / error),
  // so downstream consumers already tolerate `undefined` — they used
  // to tolerate `null` from useState.
  const tzOffsetMin = useMemo(() => -new Date().getTimezoneOffset(), []);
  const hasUser = !!user;
  const { data: water } = useWaterToday(hasUser);
  const { data: dayStatus } = useDayStatus(hasUser);
  const { data: fasting } = useFastingCurrent(hasUser);
  const { data: streak } = useStreak(tzOffsetMin, hasUser);
  const { data: cardio } = useCardioToday(viewDateIso, isToday, hasUser);
  const { data: sleep } = useSleepToday(hasUser);
  const { data: reportMetaRaw } = useReportMeta(hasUser);
  const reportMeta = useMemo(
    () =>
      reportMetaRaw?.report
        ? {
            week_index: reportMetaRaw.report.week_index,
            total_weeks: reportMetaRaw.report.total_weeks,
            checkpoints_met: reportMetaRaw.report.checkpoints_met ?? [],
          }
        : null,
    [reportMetaRaw]
  );

  // ── Weekly ritual scheduler (idempotent) ─────────────────────────
  useEffect(() => {
    rescheduleWeeklyRituals().catch(() => {});
  }, []);

  // ── Anniversary badge check ──────────────────────────────────────
  useEffect(() => {
    if (!userId) return;
    api<{
      badges: { key: string; earned_at: string | null; seen: boolean }[];
    }>("/api/badges")
      .then((res) => {
        const unseen = res.badges
          .filter((b) => b.key.startsWith("anniv_") && b.earned_at && !b.seen)
          .sort((a, b) => (b.earned_at ?? "").localeCompare(a.earned_at ?? ""))[0];
        if (unseen) {
          setAnniversary(
            unseen.key as "anniv_30d" | "anniv_60d" | "anniv_90d"
          );
        }
      })
      .catch(() => {});
  }, [userId]);

  const dismissAnniversary = useCallback(async () => {
    if (!anniversary) return;
    const key = anniversary;
    setAnniversary(null);
    try {
      await api("/api/badges", {
        method: "POST",
        body: JSON.stringify({ mark_seen: [key] }),
      });
    } catch {
      /* silent */
    }
  }, [anniversary]);

  // ── Data load ────────────────────────────────────────────────────
  // Each fetch updates its own slice of state as soon as it resolves,
  // so one slow endpoint no longer gates the entire Home render. The
  // loading spinner dismisses once profile + ledger (the critical path)
  // have landed; everything else — water, streaks, sleep, cardio, report
  // metadata, HealthKit — streams in independently.
  //
  // `secondary` says what to do with the React Query reads: "refetch" them,
  // "join" requests that are already running, or "skip" them because only
  // the viewed date changed and they don't depend on it.
  const load = useCallback(async (
    secondary: "refetch" | "join" | "skip" = "refetch"
  ) => {
    if (!userId) return;
    const tzOffsetMin = -new Date().getTimezoneOffset();
    const ledgerPath = isToday
      ? `/api/ledger/today?tz_offset_min=${tzOffsetMin}`
      : `/api/ledger/today?date=${viewDateIso}&tz_offset_min=${tzOffsetMin}`;

    // Profile — gates the onboarding redirect, so it's on the critical
    // path. If it fails we keep the old profile state (the user still
    // sees their previous data).
    const profilePromise: Promise<void> = Promise.resolve(
      supabase
        .from("profiles")
        .select("*")
        .eq("user_id", userId)
        .maybeSingle()
    )
      .then(({ data }) => {
        if (data && !data.onboarded_at) {
          router.replace("/onboarding");
          return;
        }
        if (data) setProfile(data as Profile);
      })
      .catch(() => {});

    // Ledger — complex because it merges with optimistic client state
    // (scans in flight, voice logs). Kept as one block so the merge
    // logic stays contiguous.
    const ledgerPromise: Promise<void> = api<LedgerDayResponse>(ledgerPath)
      .then((ledgerRes) => {
        // The user moved to another day while this was loading. Keep the
        // result for when they return, but don't show it under that day.
        if (viewDateRef.current !== viewDateIso) {
          writeCachedLedger(viewDateIso, ledgerRes);
          return;
        }
        serverLedgerDate.current = viewDateIso;
        const pending = isToday ? peekOptimisticLogItems() : [];
        if (pending.length > 0) {
          // Dedup by scan_id FIRST (plate/menu scans carry one through
          // from calendarCache). Name-matching is a fallback for sources
          // that don't have a scan_id (voice-log, manual meal, barcode).
          const serverScanIds = new Set(
            ledgerRes.totals.items
              .map((it) => it.scan_id)
              .filter((id): id is string => !!id)
          );
          const serverNames = new Set(
            ledgerRes.totals.items.map((it) => it.name.toLowerCase())
          );
          const stillPending = pending.filter((p) => {
            if (p.scan_id && serverScanIds.has(p.scan_id)) return false;
            return !serverNames.has(p.name.toLowerCase());
          });
          // Preserve the optimistic preview URI when the server has
          // matched by scan_id but came back WITHOUT a photo_url. Happens
          // when the storage upload silently failed on the scan route
          // (image_stored: false on the scan response) — without this
          // patch the row would show no thumbnail forever. The local
          // file:// URI still works as a fallback until the user reopens
          // the app and the cache is gone.
          const optimisticPhotosByScanId = new Map<string, string>();
          for (const p of pending) {
            if (p.scan_id && p.photo_url) {
              optimisticPhotosByScanId.set(p.scan_id, p.photo_url);
            }
          }
          const ledgerWithFallbackPhotos = {
            ...ledgerRes,
            totals: {
              ...ledgerRes.totals,
              items: ledgerRes.totals.items.map((it) => {
                if (it.photo_url || !it.scan_id) return it;
                const fallback = optimisticPhotosByScanId.get(it.scan_id);
                return fallback ? { ...it, photo_url: fallback } : it;
              }),
            },
          };
          setLedger(
            stillPending.length > 0
              ? mergePendingIntoLedger(ledgerWithFallbackPhotos, stillPending)
              : ledgerWithFallbackPhotos
          );
          if (stillPending.length === 0) {
            clearOptimisticLogItems();
          }
          // Cache the authoritative server ledger (not the pending-merged
          // one) so the next cold-open paints from the real data, not an
          // optimistic overlay that may no longer apply.
          writeCachedLedger(viewDateIso, ledgerWithFallbackPhotos);
        } else {
          setLedger(ledgerRes);
          writeCachedLedger(viewDateIso, ledgerRes);
        }
      })
      .catch((e) => {
        console.warn("ledger fetch failed", e);
      });

    // Water / day-status / fasting / streak / cardio / sleep /
    // report-meta are React Query hooks now (see secondary endpoint
    // hooks above). Invalidate on refresh so pull-to-refresh stays
    // honest; React Query returns cached data instantly and refetches
    // in the background.
    if (secondary !== "skip") {
      queryClient.invalidateQueries(
        { queryKey: ["home"] },
        { cancelRefetch: secondary === "refetch" }
      );
    }

    // Live-read HealthKit for the visible day so numbers match Apple
    // Health exactly. `getDailyStepCountSamples` with `period: 1440`
    // mirrors the day totals in the Health app's All Recorded Data view.
    if (Platform.OS === "ios") {
      (isToday
        ? Promise.all([HK.readTodaySteps(), HK.readTodayActiveEnergy()])
        : Promise.all([
            HK.readDaySteps(viewDateIso),
            HK.readDayActiveEnergy(viewDateIso),
          ])
      )
        .then(([steps, activeKcal]) => {
          if (viewDateRef.current !== viewDateIso) return;
          setLiveToday({ steps, activeKcal });
        })
        .catch(() => {
          setLiveToday(null);
        });
    } else {
      setLiveToday(null);
    }

    // Dismiss the loading spinner as soon as the critical path
    // (profile + ledger) has resolved. Everything else keeps streaming
    // into its own state slice after this point.
    await Promise.all([profilePromise, ledgerPromise]);
    setLoading(false);
  }, [userId, isToday, viewDateIso]);

  const focusedRef = useRef(false);
  const lastFocusDate = useRef<string | null>(null);
  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      setTodayIso(localDayIso(0));
      // Optimistic pre-merge so a returning user sees their just-logged
      // meal within a frame — before load() completes. load() then does
      // its own merge against the fresh server response and clears the
      // buffer only when server has caught up. Only merge on today —
      // pending items shouldn't leak into past/future day views.
      const pending = isToday ? peekOptimisticLogItems() : [];
      if (pending.length > 0) {
        setLedger((prev) =>
          prev ? mergePendingIntoLedger(prev, pending) : prev
        );
      }
      // This also runs when the viewed date changes, because load does.
      const last = lastFocusDate.current;
      lastFocusDate.current = viewDateIso;
      load(last === null ? "join" : last === viewDateIso ? "refetch" : "skip");
      // Pull server state for any plate scans that were in flight when
      // the app was closed. Push notifications also handle this path,
      // but a user who denied push permission (or opened the app before
      // the push arrived) still gets their result.
      void reconcileScansFromServer();
      return () => {
        focusedRef.current = false;
      };
    }, [load])
  );

  // Reopening the app: refresh if it was away for a while or the date has
  // changed. Leaving it: save what's on screen for the next cold start.
  const profileRef = useRef(profile);
  profileRef.current = profile;
  useEffect(() => {
    let leftAt: number | null = null;
    let leftDay = localDayIso(0);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        leftAt = Date.now();
        leftDay = localDayIso(0);
        if (userId && profileRef.current) {
          void saveHomeSnapshot(userId, leftDay, profileRef.current);
        }
        return;
      }
      if (state !== "active" || leftAt === null) return;
      const away = Date.now() - leftAt;
      leftAt = null;
      if (leftDay !== localDayIso(0)) {
        // Changes viewDateIso, which reloads the ledger for the new day.
        setTodayIso(localDayIso(0));
        void queryClient.invalidateQueries({ queryKey: ["home"] });
      } else if (focusedRef.current && away > 5 * 60_000) {
        void load();
      }
    });
    return () => sub.remove();
  }, [userId, load]);

  // Date-strip changes: the focus effect above re-runs and fetches the new
  // day; this paints the saved copy of it in the meantime.
  // Ref guards the initial mount, which has its own cache read below.
  const initialDateMountRef = useRef(true);
  useEffect(() => {
    if (initialDateMountRef.current) {
      initialDateMountRef.current = false;
      return;
    }
    // Instead of clearing to null (which flashes a spinner), paint the
    // cached ledger for the new date if we have one. The fresh fetch
    // via load() replaces it shortly after.
    serverLedgerDate.current = null;
    void readCachedLedger(viewDateIso).then((cached) => {
      if (viewDateRef.current !== viewDateIso) return;
      if (serverLedgerDate.current === viewDateIso) return;
      setLedger(cached);
    });
  }, [viewDateIso]);

  // Mount-time cache read: paint the last-known ledger for today before
  // useFocusEffect's load() even starts. First frame of a cold-open now
  // shows the ring + meals instead of a loading spinner.
  useEffect(() => {
    if (!userId) return;
    void Promise.all([
      readCachedLedger(viewDateIso),
      restoreHomeSnapshot(userId, viewDateIso),
    ]).then(([cached, savedProfile]) => {
      if (savedProfile) setProfile((p) => p ?? savedProfile);
      if (viewDateRef.current !== viewDateIso) return;
      if (!cached || serverLedgerDate.current === viewDateIso) return;
      setLedger(cached);
      // Without the profile the ring would show a default target and then
      // jump, so keep the skeleton until it arrives.
      if (savedProfile) setLoading(false);
    });
    // Intentionally one-shot on mount; date changes are handled by the
    // effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addWater = async (ml: number) => {
    if (!water) return;
    const prev = water;
    const next: WaterTodayResponse = {
      ...water,
      total_ml: water.total_ml + ml,
      entries: water.entries + 1,
    };
    // Optimistic cache update: writes to React Query's cache directly
    // so the UI re-renders with the new total in the same frame. On
    // POST failure we restore the prior value; on success we invalidate
    // so the next read refetches the authoritative server value.
    queryClient.setQueryData(homeKeys.water(), next);
    try {
      await api("/api/water/log", {
        method: "POST",
        body: JSON.stringify({ ml }),
      });
      markDayDirty();
      queryClient.invalidateQueries({ queryKey: homeKeys.water() });
    } catch {
      queryClient.setQueryData(homeKeys.water(), prev);
    }
  };

  const applyFreeze = useCallback(async () => {
    if (!streak || streak.freezes_available_this_month <= 0) return;
    const target = streak.freezable_days[0];
    if (!target) return;
    Alert.alert(
      isArabic ? "تجميد اليوم؟" : "Freeze this day?",
      isArabic
        ? `سنستخدم واحدًا من ${streak.freezes_available_this_month} تجميدات لهذا الشهر.`
        : `We'll use one of your ${streak.freezes_available_this_month} freezes this month.`,
      [
        { text: isArabic ? "إلغاء" : "Cancel", style: "cancel" },
        {
          text: isArabic ? "تجميد" : "Freeze",
          onPress: async () => {
            try {
              await api("/api/streaks/freeze", {
                method: "POST",
                body: JSON.stringify({ day: target }),
              });
              haptics.success();
              load();
            } catch {
              haptics.errorHaptic();
            }
          },
        },
      ]
    );
  }, [streak, isArabic, load]);

  // ── Loading ──────────────────────────────────────────────────────
  // Render a skeleton (greeting + ring placeholder + two meal row
  // skeletons) instead of a bare spinner. Keeps the user oriented
  // during the ~500ms-2s cold-start fetch so the screen never feels
  // like a dead loading page.
  if (loading) {
    return (
      <SafeAreaView style={styles.shell} edges={["top", "bottom"]}>
        <HomeSkeleton />
      </SafeAreaView>
    );
  }

  // ── Derived values ───────────────────────────────────────────────
  const baseKcalTarget =
    dayStatus?.adjusted_target ??
    dayStatus?.base_target ??
    profile?.daily_kcal_target ??
    2200;
  // Total burned kcal for today (steps + cardio sessions). Computed
  // regardless of the add-to-target toggle so the chip can show the
  // amount even when it's not currently applied to the ring.
  const burnedKcalToday = isToday
    ? (cardio?.activity.active_kcal ?? 0) +
      (cardio?.sessions.reduce((s, x) => s + (x.kcal_burned ?? 0), 0) ?? 0)
    : 0;
  // When the user opts in, the daily ring expands to cover that burn.
  const cardioBurnKcal = profile?.add_cardio_to_target ? burnedKcalToday : 0;
  const kcalTarget = baseKcalTarget + cardioBurnKcal;
  const totals = ledger?.totals;
  const kcalLow = totals?.kcal.low ?? 0;
  const kcalHigh = totals?.kcal.high ?? 0;

  return (
    <SafeAreaView style={styles.shell} edges={["top", "bottom"]}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: spacing.xxl * 3 }}
        // Perf: lock scroll to one axis at a time so horizontal
        // swipes on the metric pager don't fight this vertical
        // ScrollView for the pan responder.
        directionalLockEnabled
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              // Kick heavy syncs in the background — each silently
              // reloads once done, folding fresh data in without
              // blocking the spinner.
              if (user?.id) {
                syncHealthNow(user.id, { force: true })
                  .then(() => load())
                  .catch(() => {});
              }
              api("/api/integrations/whoop/sync", { method: "POST" })
                .then(() => load())
                .catch(() => {});
              api("/api/integrations/oura/sync", { method: "POST" })
                .then(() => load())
                .catch(() => {});
              void reconcileScansFromServer();
              // AWAITED: today-only HK read (~200ms) + ledger reload.
              // One extra round-trip means today's step count already
              // matches Health.app the instant the spinner drops.
              if (user?.id) {
                await syncTodayHealthNow(user.id).catch(() => {});
              }
              await load();
              setRefreshing(false);
            }}
            tintColor={colors.gold}
          />
        }
      >
        <Header
          streakDays={streak?.current_days ?? 0}
          onStreakTap={() => setStreakSheetOpen(true)}
          onStreakLongPress={
            // Shortcut: skip the StreakSheet when the user has an
            // available freeze AND there's at least one freezable
            // past day. Falls back to just opening the sheet when
            // either precondition fails so the long-press never
            // feels "dead".
            streak &&
            streak.freezes_available_this_month > 0 &&
            streak.freezable_days.length > 0
              ? applyFreeze
              : () => setStreakSheetOpen(true)
          }
          fastingActive={fasting?.active ?? null}
          isPro={isPro}
          isArabic={isArabic}
        />
        <TrialBanner
          status={ent.status}
          expiresAt={ent.expires_at}
          willRenew={ent.will_renew}
          isArabic={isArabic}
        />
        {ramadan?.active ? (
          <RamadanBanner status={ramadan} isArabic={isArabic} />
        ) : null}
        <DateStrip
          days={dateStrip}
          selectedOffset={viewOffset}
          onSelect={setViewOffset}
          isArabic={isArabic}
        />
        {!isToday ? (
          <Pressable
            onPress={() => setViewOffset(0)}
            style={styles.todayPill}
            accessibilityRole="button"
            accessibilityLabel={
              isArabic ? "ارجع إلى اليوم" : "Jump back to today"
            }
          >
            <Ionicons name="return-up-back" size={14} color={colors.gold} />
            <Text style={styles.todayPillText}>
              {isArabic ? "اليوم" : "Today"}
            </Text>
          </Pressable>
        ) : null}
        {isToday && dayStatus?.kind && dayStatus.kind !== "none" ? (
          <DayStatusChip status={dayStatus} isArabic={isArabic} />
        ) : null}
        {!isToday && ledger?.planned_items && ledger.planned_items.length > 0 ? (
          <PlannedChip isArabic={isArabic} />
        ) : null}

        <MetricPager
          pageIndex={pageIndex}
          onPageChange={setPageIndex}
          nutrition={{
            target: kcalTarget,
            eatenLow: kcalLow,
            eatenHigh: kcalHigh,
            protein: {
              value: Math.round(midOf(totals?.protein_g)),
              target: profile?.daily_protein_g ?? 0,
            },
            carbs: {
              value: Math.round(midOf(totals?.carb_g)),
              target: profile?.daily_carb_g ?? 0,
            },
            fat: {
              value: Math.round(midOf(totals?.fat_g)),
              target: profile?.daily_fat_g ?? 0,
            },
            macroMode,
            onToggleMode: toggleMacroMode,
            items: totals?.items ?? [],
            burnedKcal: Math.round(burnedKcalToday),
            addCardioToTarget: !!profile?.add_cardio_to_target,
            onToggleCardioAdd: toggleCardioAdd,
          }}
          wellness={{
            fiber: {
              value: Math.round(midOf(totals?.fiber_g)),
              target: profile?.daily_fiber_g ?? 25,
            },
            sugar: {
              value: Math.round(midOf(totals?.sugar_g)),
              target: profile?.daily_sugar_g ?? 50,
            },
            sodium: {
              value: Math.round(midOf(totals?.sodium_mg)),
              target: profile?.daily_sodium_mg ?? 2300,
            },
            sleep: isToday ? (sleep ?? null) : null,
          }}
          activity={(() => {
            // Steps + burned kcal are now fetched for past days too
            // (cardio endpoint accepts ?day=). Water is still today-only
            // — no historical water logging surface yet.
            const serverSteps = cardio?.activity.steps ?? null;
            const serverActiveKcal = cardio?.activity.active_kcal ?? null;
            const sessionsKcal =
              cardio?.sessions.reduce(
                (s, x) => s + (x.kcal_burned ?? 0),
                0
              ) ?? 0;
            // On iOS, prefer the live HealthKit read if it's non-zero —
            // guarantees parity with Apple Health rather than showing
            // the last-synced `daily_activity` snapshot (which can be
            // days stale for past-day views). Fall back to server if
            // HK returns 0 or null (permission denied, no watch, etc.)
            // so the server's record is still respected when HK can't
            // speak. Applies to every day the user navigates to, not
            // just today.
            const displayedSteps =
              liveToday && liveToday.steps > 0
                ? liveToday.steps
                : serverSteps;
            const displayedActiveKcal =
              liveToday && liveToday.activeKcal > 0
                ? liveToday.activeKcal
                : serverActiveKcal;
            // Preserve null through to the UI when there's truly no data
            // (no daily_activity row AND no logged sessions). Shows "—"
            // instead of "0" so a day you haven't synced yet doesn't
            // look identical to a day you walked zero steps.
            const burnedKcal =
              displayedActiveKcal == null && sessionsKcal === 0
                ? null
                : (displayedActiveKcal ?? 0) + sessionsKcal;
            return {
              steps: displayedSteps,
              burnedKcal,
              waterMl: isToday ? water?.total_ml ?? 0 : 0,
              waterTarget: water?.target_ml ?? 2500,
              onAddWater: () => addWater(250),
              isToday,
              healthSyncing,
              onResyncHealth: () => {
                if (!user?.id || healthSyncing) return;
                setHealthSyncing(true);
                void (async () => {
                  try {
                    const res = await syncHealthNow(user.id, {
                      force: true,
                      resyncHistory: true,
                    });
                    void load();
                    showHealthSyncResult(res, t);
                  } finally {
                    setHealthSyncing(false);
                  }
                })();
              },
            };
          })()}
          isArabic={isArabic}
        />

        {isToday ? <OnboardingChecklist isArabic={isArabic} /> : null}

        {isToday && pendingScans.length > 0 ? (
          <PendingScansSection scans={pendingScans} t={t} />
        ) : null}

        {isToday && sleep ? (
          <SleepCard
            lastNight={
              sleep.last_night
                ? {
                    duration_minutes: sleep.last_night.duration_minutes,
                    sleep_score: sleep.last_night.sleep_score,
                    hrv_ms: sleep.last_night.hrv_ms,
                    source: sleep.last_night.source,
                  }
                : null
            }
            sevenDay={sleep.seven_day}
          />
        ) : null}

        <MealsList
          totals={totals}
          plannedItems={ledger?.planned_items ?? []}
          expanded={expandedSlots}
          onToggle={(slot) =>
            setExpandedSlots((prev) => {
              const next = new Set(prev);
              if (next.has(slot)) next.delete(slot);
              else next.add(slot);
              return next;
            })
          }
          onItemTap={setSelectedMeal}
          isToday={isToday}
          isArabic={isArabic}
        />

        {isToday ? (
          <View style={styles.footerCards}>
            <ReportCard
              meta={reportMeta}
              isPro={isPro}
              isArabic={isArabic}
              t={t}
            />
            {isWrappedWindow(new Date()) ? (
              <WrappedCard isArabic={isArabic} />
            ) : null}
            {streak ? (
              <StreakCardCompact
                streak={streak}
                onTap={() => setStreakSheetOpen(true)}
                isArabic={isArabic}
              />
            ) : null}
          </View>
        ) : null}
      </ScrollView>

      {isToday ? (
        <QuickLogFab
          actions={[
            {
              key: "voice",
              label: isArabic ? "قل ما أكلت" : "Say what you ate",
              icon: "mic-outline",
              tint: colors.gold,
              onPress: () => router.push("/voice-log"),
            },
            {
              key: "plate",
              label: isArabic ? "امسح الطبق" : "Scan a plate",
              icon: "camera-outline",
              tint: colors.gold,
              onPress: () => router.push("/scan/plate"),
            },
            {
              key: "barcode",
              label: isArabic ? "الباركود" : "Barcode",
              icon: "barcode-outline",
              tint: colors.gold,
              onPress: () => router.push("/scan/barcode"),
            },
            {
              key: "manual",
              label: isArabic ? "إضافة يدوية" : "Add manually",
              icon: "create-outline",
              tint: colors.ink,
              onPress: () => router.push("/manual-meal"),
            },
            {
              key: "water",
              label: isArabic ? "أضف ماء" : "Add water",
              icon: "water-outline",
              tint: colors.mint,
              onPress: () => addWater(250),
            },
            {
              key: "weight",
              label: isArabic ? "سجل الوزن" : "Log weight",
              icon: "speedometer-outline",
              tint: colors.coral,
              onPress: () => router.push("/progress"),
            },
            {
              key: "cardio",
              label: isArabic ? "سجل الكارديو" : "Log cardio",
              icon: "walk-outline",
              tint: colors.mint,
              onPress: () => router.push("/log-cardio"),
            },
          ]}
        />
      ) : null}

      <AnniversaryModal
        badge={anniversary}
        streakDays={streak?.current_days ?? 0}
        mealCount={ledger?.totals.items.length ?? 0}
        onDismiss={dismissAnniversary}
        t={t}
        isArabic={isArabic}
      />

      <StreakSheet
        open={streakSheetOpen}
        onClose={() => setStreakSheetOpen(false)}
        streak={streak ?? null}
        onFreeze={applyFreeze}
        isArabic={isArabic}
      />
      <MealDetailSheet
        items={selectedMeal}
        onClose={() => setSelectedMeal(null)}
        onDelete={async (ids) => {
          // Optimistic delete: strip the items out of local ledger state
          // + totals IMMEDIATELY so the ring, macros, and meal list
          // respond within a frame. Without this, the user sees stale
          // numbers for the full server round-trip (~400ms) + refetch
          // (~600ms) = >1s of lag on a destructive action, which reads
          // as "it didn't work". Server call happens below; the final
          // load() reconciles against authoritative state.
          const idSet = new Set(ids);
          // Also drop any pending optimistic items whose scan_id
          // matches a deleted server row — otherwise mergePendingIntoLedger
          // on the next focus could re-inject them.
          clearOptimisticLogItems();
          setLedger((prev) => {
            if (!prev) return prev;
            const keep = prev.totals.items.filter((it) => !idSet.has(it.id));
            const sum = (
              getter: (
                it: (typeof keep)[number]
              ) => { low: number; high: number } | null
            ) => {
              let low = 0;
              let high = 0;
              for (const it of keep) {
                const r = getter(it);
                if (r) {
                  low += r.low;
                  high += r.high;
                }
              }
              return { low, high };
            };
            return {
              ...prev,
              totals: {
                items: keep,
                kcal: sum((it) => ({ low: it.kcal_low, high: it.kcal_high })),
                protein_g: sum((it) => ({ low: it.protein_g_low, high: it.protein_g_high })),
                carb_g: sum((it) => ({ low: it.carb_g_low, high: it.carb_g_high })),
                fat_g: sum((it) => ({ low: it.fat_g_low, high: it.fat_g_high })),
                sodium_mg: sum((it) =>
                  it.sodium_mg_low != null && it.sodium_mg_high != null
                    ? { low: it.sodium_mg_low, high: it.sodium_mg_high }
                    : null
                ),
                fiber_g: sum((it) =>
                  it.fiber_g_low != null && it.fiber_g_high != null
                    ? { low: it.fiber_g_low, high: it.fiber_g_high }
                    : null
                ),
                sugar_g: sum((it) =>
                  it.sugar_g_low != null && it.sugar_g_high != null
                    ? { low: it.sugar_g_low, high: it.sugar_g_high }
                    : null
                ),
                saturated_fat_g: sum((it) =>
                  it.saturated_fat_g_low != null && it.saturated_fat_g_high != null
                    ? { low: it.saturated_fat_g_low, high: it.saturated_fat_g_high }
                    : null
                ),
              },
            };
          });

          // Server delete for the real rows. Skip negative synthetic IDs
          // that come from mergePendingIntoLedger — those live only in
          // local state (now already dropped by the setLedger above).
          const serverIds = ids.filter((id) => id > 0);
          // Fire sequentially so a partial-failure surfaces clearly
          // instead of leaving a half-deleted plate-scan group.
          try {
            for (const id of serverIds) {
              await api(`/api/ledger/item/${id}`, { method: "DELETE" });
            }
          } catch (e) {
            // Server rejected the delete — restore the ledger from the
            // authoritative source so the user doesn't see a false
            // "deleted" state. MealDetailSheet will re-throw the alert.
            await load();
            throw e;
          }
          markDayDirty();
          // Final reconcile against server. If server drifted (silent
          // RLS block, etc.), this brings the UI back to truth. The server
          // has confirmed the delete, so the sheet needn't wait for it.
          void load();
        }}
        onEditPortion={async (itemId, scale, portionEstimate) => {
          // Optimistic rescale: multiply the targeted row's macros by
          // `scale` in local state so the ring + meal detail reflect
          // the change in the same frame. Server PATCH follows; final
          // load() reconciles. Keep the sheet's locally-held `items`
          // in sync too via setSelectedMeal so the open sheet re-renders.
          const scaleNum = (n: number | null) =>
            n == null ? null : Math.round(Number(n) * scale);
          const scaleDec = (n: number | null) =>
            n == null ? null : Math.round(Number(n) * scale * 10) / 10;
          const rescale = <T extends MealItemRow>(it: T): T => ({
            ...it,
            portion_estimate: portionEstimate,
            kcal_low: scaleNum(it.kcal_low)!,
            kcal_high: scaleNum(it.kcal_high)!,
            protein_g_low: scaleDec(it.protein_g_low)!,
            protein_g_high: scaleDec(it.protein_g_high)!,
            carb_g_low: scaleDec(it.carb_g_low)!,
            carb_g_high: scaleDec(it.carb_g_high)!,
            fat_g_low: scaleDec(it.fat_g_low)!,
            fat_g_high: scaleDec(it.fat_g_high)!,
            sodium_mg_low: scaleNum(it.sodium_mg_low ?? null),
            sodium_mg_high: scaleNum(it.sodium_mg_high ?? null),
            fiber_g_low: scaleDec(it.fiber_g_low ?? null),
            fiber_g_high: scaleDec(it.fiber_g_high ?? null),
            sugar_g_low: scaleDec(it.sugar_g_low ?? null),
            sugar_g_high: scaleDec(it.sugar_g_high ?? null),
            saturated_fat_g_low: scaleDec(it.saturated_fat_g_low ?? null),
            saturated_fat_g_high: scaleDec(it.saturated_fat_g_high ?? null),
          });

          setLedger((prev) => {
            if (!prev) return prev;
            const nextItems = prev.totals.items.map((it) =>
              it.id === itemId ? rescale(it) : it
            );
            const sum = (
              getter: (
                it: (typeof nextItems)[number]
              ) => { low: number; high: number } | null
            ) => {
              let low = 0;
              let high = 0;
              for (const it of nextItems) {
                const r = getter(it);
                if (r) {
                  low += r.low;
                  high += r.high;
                }
              }
              return { low, high };
            };
            return {
              ...prev,
              totals: {
                items: nextItems,
                kcal: sum((it) => ({ low: it.kcal_low, high: it.kcal_high })),
                protein_g: sum((it) => ({ low: it.protein_g_low, high: it.protein_g_high })),
                carb_g: sum((it) => ({ low: it.carb_g_low, high: it.carb_g_high })),
                fat_g: sum((it) => ({ low: it.fat_g_low, high: it.fat_g_high })),
                sodium_mg: sum((it) =>
                  it.sodium_mg_low != null && it.sodium_mg_high != null
                    ? { low: it.sodium_mg_low, high: it.sodium_mg_high }
                    : null
                ),
                fiber_g: sum((it) =>
                  it.fiber_g_low != null && it.fiber_g_high != null
                    ? { low: it.fiber_g_low, high: it.fiber_g_high }
                    : null
                ),
                sugar_g: sum((it) =>
                  it.sugar_g_low != null && it.sugar_g_high != null
                    ? { low: it.sugar_g_low, high: it.sugar_g_high }
                    : null
                ),
                saturated_fat_g: sum((it) =>
                  it.saturated_fat_g_low != null && it.saturated_fat_g_high != null
                    ? { low: it.saturated_fat_g_low, high: it.saturated_fat_g_high }
                    : null
                ),
              },
            };
          });
          // Keep the open sheet showing the rescaled numbers.
          setSelectedMeal((prev) =>
            prev
              ? prev.map((it) => (it.id === itemId ? rescale(it) : it))
              : prev
          );

          try {
            await api(`/api/ledger/item/${itemId}`, {
              method: "PATCH",
              body: JSON.stringify({ scale, portion_estimate: portionEstimate }),
            });
          } catch (e) {
            // Server rejected — restore truth and re-throw so the sheet
            // surfaces the error alert.
            await load();
            throw e;
          }
          markDayDirty();
          void load();
        }}
        isArabic={isArabic}
      />
    </SafeAreaView>
  );
}

// ────────────────────────────────────────────────────────────────────
// Header

function Header({
  streakDays,
  onStreakTap,
  onStreakLongPress,
  fastingActive,
  isPro,
  isArabic,
}: {
  streakDays: number;
  onStreakTap: () => void;
  onStreakLongPress?: () => void;
  fastingActive: { started_at: string; target_hours: number } | null;
  isPro: boolean;
  isArabic: boolean;
}) {
  return (
    <View style={styles.headerRow}>
      <Wordmark size={20} />
      <View style={styles.headerRight}>
        {fastingActive ? (
          <Pressable
            style={styles.fastingPill}
            onPress={() => router.push("/fasting")}
            accessibilityRole="button"
            accessibilityLabel={
              isArabic
                ? `صيام نشط ${formatFastElapsed(fastingActive.started_at)}`
                : `Active fast, ${formatFastElapsed(fastingActive.started_at)}`
            }
          >
            <Ionicons name="hourglass" size={12} color={colors.gold} />
            <Text style={styles.fastingPillText}>
              {formatFastElapsed(fastingActive.started_at)}
            </Text>
          </Pressable>
        ) : null}
        {!isPro ? (
          <Pressable
            style={styles.planPill}
            onPress={() => router.push("/paywall")}
            accessibilityRole="button"
            accessibilityLabel={
              isArabic ? "افتح Pro" : "Free plan — upgrade to Pro"
            }
          >
            <Text style={styles.planPillText}>
              {isArabic ? "مجاني" : "Free"}
            </Text>
            <Text style={styles.planPillArrow}>→</Text>
          </Pressable>
        ) : null}
        <Pressable
          style={styles.streakChip}
          onPress={() => {
            haptics.tap();
            onStreakTap();
          }}
          onLongPress={
            onStreakLongPress
              ? () => {
                  haptics.tapMedium();
                  onStreakLongPress();
                }
              : undefined
          }
          delayLongPress={450}
          accessibilityRole="button"
          accessibilityLabel={
            isArabic
              ? `سلسلة ${streakDays} أيام. اضغط للتفاصيل، أو اضغط مطولاً لتجميد يوم`
              : `Streak ${streakDays} ${streakDays === 1 ? "day" : "days"}. Tap for details, long-press to freeze a day`
          }
        >
          <Ionicons name="flame" size={14} color={colors.gold} />
          <Text style={styles.streakChipText}>{streakDays}</Text>
        </Pressable>
        <Pressable
          style={styles.avatarBtn}
          onPress={() => router.push("/settings")}
          accessibilityRole="button"
          accessibilityLabel={isArabic ? "الإعدادات" : "Settings"}
        >
          <Ionicons name="person-outline" size={18} color={colors.ink} />
        </Pressable>
      </View>
    </View>
  );
}

// ────────────────────────────────────────────────────────────────────
// Ramadan banner (live iftar/suhoor countdown)

function RamadanBanner({
  status,
  isArabic,
}: {
  status: NonNullable<ReturnType<typeof useRamadan>["status"]>;
  isArabic: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, []);
  const t = status.today;
  if (!t) return null;
  // Use whichever countdown is smaller (nearer event).
  const inFast = t.in_fast_window;
  const baseSecs = inFast
    ? (t.seconds_until_maghrib ?? 0)
    : (t.seconds_until_fajr ?? 0);
  const seconds = Math.max(
    0,
    baseSecs - Math.floor((now - Date.now()) / 1000)
  );
  return (
    <View style={styles.ramadanBanner}>
      <Ionicons name="moon" size={14} color={colors.gold} />
      <View style={{ flex: 1 }}>
        <Text style={styles.ramadanKicker}>
          {isArabic
            ? `رمضان · يوم ${status.day_num ?? "—"}/${status.total_days ?? "—"}`
            : `RAMADAN · DAY ${status.day_num ?? "—"}/${status.total_days ?? "—"}`}
        </Text>
        <Text style={styles.ramadanBody}>
          {inFast
            ? isArabic
              ? `الإفطار خلال ${formatHms(seconds)}`
              : `Iftar in ${formatHms(seconds)}`
            : isArabic
              ? `الفجر خلال ${formatHms(seconds)}`
              : `Suhoor closes in ${formatHms(seconds)}`}
        </Text>
      </View>
    </View>
  );
}

// ────────────────────────────────────────────────────────────────────
// Trial-ending banner. Renders whenever a Pro trial is active and
// expires within 7 local days. Tapping opens the paywall — for
// will_renew=true users this is manage-subscription-style, for
// will_renew=false it's the standard "continue with Pro" CTA. The
// backend fires push nudges at 3d/1d/0d marks; this banner is the
// always-visible companion so users don't miss it if push is off.

function TrialBanner({
  status,
  expiresAt,
  willRenew,
  isArabic,
}: {
  status: string;
  expiresAt: string | null;
  willRenew: boolean;
  isArabic: boolean;
}) {
  if (status !== "trial" || !expiresAt) return null;
  const msLeft = new Date(expiresAt).getTime() - Date.now();
  const daysLeft = Math.max(0, Math.ceil(msLeft / 86_400_000));
  if (daysLeft > 7) return null;

  const timeLabel =
    daysLeft === 0
      ? isArabic
        ? "ينتهي اليوم"
        : "Ends today"
      : daysLeft === 1
        ? isArabic
          ? "يوم واحد متبقّي"
          : "1 day left"
        : isArabic
          ? `${daysLeft} أيام متبقية`
          : `${daysLeft} days left`;

  const body = willRenew
    ? isArabic
      ? "ستستمر تلقائياً على Pro. يمكن الإلغاء من الإعدادات."
      : "You'll continue on Pro automatically — cancel anytime in Settings."
    : isArabic
      ? "تابع مع Pro لتحتفظ بكل شيء جربته."
      : "Continue with Pro to keep everything you've tried.";

  return (
    <Pressable
      onPress={() => router.push("/paywall")}
      style={styles.trialBanner}
      accessibilityRole="button"
      accessibilityLabel={
        isArabic
          ? `تجربة، ${timeLabel}. ${body}`
          : `Trial, ${timeLabel}. ${body}`
      }
    >
      <Ionicons name="sparkles" size={14} color={colors.gold} />
      <View style={{ flex: 1 }}>
        <Text style={styles.trialKicker}>
          {isArabic ? `تجربة · ${timeLabel}` : `TRIAL · ${timeLabel}`}
        </Text>
        <Text style={styles.trialBody}>{body}</Text>
      </View>
      <Ionicons name="chevron-forward" size={16} color={colors.dim} />
    </Pressable>
  );
}

// ────────────────────────────────────────────────────────────────────
// Date strip (7 days)

interface DateStripDay {
  offset: number;
  labelEn: string;
  day: number;
  isToday: boolean;
}

function buildDateStrip(viewOffset: number): DateStripDay[] {
  const today = new Date();
  const labels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const days: DateStripDay[] = [];
  for (let i = viewOffset - 3; i <= viewOffset + 3; i += 1) {
    const d = new Date(today);
    d.setDate(today.getDate() + i);
    days.push({
      offset: i,
      labelEn: labels[d.getDay()],
      day: d.getDate(),
      isToday: i === 0,
    });
  }
  return days;
}

function DateStrip({
  days,
  selectedOffset,
  onSelect,
  isArabic,
}: {
  days: DateStripDay[];
  selectedOffset: number;
  onSelect: (offset: number) => void;
  isArabic: boolean;
}) {
  const arLabels: Record<string, string> = {
    Sun: "أحد",
    Mon: "إثن",
    Tue: "ثلاث",
    Wed: "أرب",
    Thu: "خم",
    Fri: "جم",
    Sat: "سبت",
  };
  return (
    <View style={styles.dateStrip}>
      {days.map((d) => {
        const selected = d.offset === selectedOffset;
        return (
          <Pressable
            key={d.offset}
            style={styles.dateCell}
            onPress={() => onSelect(d.offset)}
          >
            <Text
              style={[
                styles.dateLabel,
                selected && styles.dateLabelSelected,
                d.isToday && !selected && styles.dateLabelToday,
              ]}
            >
              {isArabic ? arLabels[d.labelEn] : d.labelEn}
            </Text>
            <View
              style={[
                styles.dateCircle,
                selected && styles.dateCircleSelected,
              ]}
            >
              <Text
                style={[
                  styles.dateDay,
                  selected && styles.dateDaySelected,
                ]}
              >
                {d.day}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

// ────────────────────────────────────────────────────────────────────
// Day-status chip (Lift day / Rest day)

function DayStatusChip({
  status,
  isArabic,
}: {
  status: DayStatusResponse;
  isArabic: boolean;
}) {
  const label =
    status.kind === "lift"
      ? isArabic
        ? "يوم تمرين"
        : "Lift day"
      : status.kind === "rest"
        ? isArabic
          ? "يوم راحة"
          : "Rest day"
        : "";
  if (!label) return null;
  const deltaLabel =
    status.delta_applied !== 0
      ? ` · ${status.delta_applied > 0 ? "+" : ""}${status.delta_applied} kcal`
      : "";
  return (
    <View style={styles.dayChipRow}>
      <View style={styles.dayChip}>
        <Ionicons
          name={status.kind === "lift" ? "barbell" : "moon"}
          size={12}
          color={colors.dim}
        />
        <Text style={styles.dayChipText}>
          {label}
          {deltaLabel}
        </Text>
      </View>
    </View>
  );
}

function PlannedChip({ isArabic }: { isArabic: boolean }) {
  return (
    <View style={styles.dayChipRow}>
      <Pressable
        style={styles.dayChip}
        onPress={() => router.push("/meal-plan")}
      >
        <Ionicons name="calendar" size={12} color={colors.gold} />
        <Text style={[styles.dayChipText, { color: colors.gold }]}>
          {isArabic ? "معاينة الخطة" : "Plan preview"}
        </Text>
      </Pressable>
    </View>
  );
}

// ────────────────────────────────────────────────────────────────────
// Metric pager

interface NutritionData {
  target: number;
  eatenLow: number;
  eatenHigh: number;
  protein: { value: number; target: number };
  carbs: { value: number; target: number };
  fat: { value: number; target: number };
  macroMode: "remaining" | "eaten";
  onToggleMode: () => void;
  items: MealItemRow[];
  // Contextual "eat back burned calories" chip. The chip only renders
  // when (a) viewing today, (b) the user has burned ≥50 kcal, and
  // the toggle hooks into profile.add_cardio_to_target server-side.
  burnedKcal: number;
  addCardioToTarget: boolean;
  onToggleCardioAdd: () => void;
}

interface WellnessData {
  fiber: { value: number; target: number };
  sugar: { value: number; target: number };
  sodium: { value: number; target: number };
  sleep: SleepTodayResponse | null;
}

interface ActivityData {
  steps: number | null;
  burnedKcal: number | null;
  waterMl: number;
  waterTarget: number;
  onAddWater: () => void;
  // When both steps and burnedKcal are null/empty on today, the
  // ActivityPage renders a "Resync Apple Health" CTA in the empty
  // space below the water card. Pass a handler that re-runs the
  // 90-day health backfill; the Home refresh loop will pick up the
  // new data on the next tick.
  isToday: boolean;
  healthSyncing: boolean;
  onResyncHealth: () => void;
}

const MetricPager = memo(function MetricPager({
  pageIndex,
  onPageChange,
  nutrition,
  wellness,
  activity,
  isArabic,
}: {
  pageIndex: number;
  onPageChange: (idx: number) => void;
  nutrition: NutritionData;
  wellness: WellnessData;
  activity: ActivityData;
  isArabic: boolean;
}) {
  const listRef = useRef<FlatList>(null);
  const pages = ["nutrition", "wellness", "activity"] as const;
  return (
    <View>
      <FlatList
        ref={listRef}
        data={pages}
        keyExtractor={(p) => p}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        snapToInterval={SCREEN_WIDTH}
        decelerationRate="fast"
        // Perf: render one page at a time, keep a small window around
        // the visible page, and let RN detach off-screen page views so
        // the CalorieRing SVG on page 0 doesn't stay mounted when the
        // user swipes to Wellness / Activity.
        initialNumToRender={1}
        maxToRenderPerBatch={1}
        windowSize={3}
        removeClippedSubviews
        getItemLayout={(_, index) => ({
          length: SCREEN_WIDTH,
          offset: SCREEN_WIDTH * index,
          index,
        })}
        onMomentumScrollEnd={(e) => {
          const idx = Math.round(
            e.nativeEvent.contentOffset.x / SCREEN_WIDTH
          );
          onPageChange(idx);
        }}
        renderItem={({ item }) => {
          if (item === "nutrition")
            return <NutritionPage data={nutrition} isArabic={isArabic} />;
          if (item === "wellness")
            return <WellnessPage data={wellness} isArabic={isArabic} />;
          return <ActivityPage data={activity} isArabic={isArabic} />;
        }}
      />
      <Dots count={3} active={pageIndex} />
    </View>
  );
});

function Dots({ count, active }: { count: number; active: number }) {
  return (
    <View style={styles.dotsRow}>
      {Array.from({ length: count }).map((_, i) => (
        <View
          key={i}
          style={[styles.dot, i === active && styles.dotActive]}
        />
      ))}
    </View>
  );
}

// ────────────────────────────────────────────────────────────────────
// Page 0 — Nutrition

const NutritionPage = memo(function NutritionPage({
  data,
  isArabic,
}: {
  data: NutritionData;
  isArabic: boolean;
}) {
  const tileMode = data.macroMode === "eaten" ? "eaten" : "left";
  // Only score the day once we actually have logs — scoring an empty
  // day returns the baseline "good" which is misleading when the
  // user hasn't eaten anything yet.
  const dailyScore = data.items.length > 0 ? scoreDay(data.items) : null;
  // Chip only renders when there's meaningful burn to talk about. 50
  // kcal is roughly 1k passive steps — below that it's noise.
  const showBurnChip = data.burnedKcal >= 50;
  return (
    <View style={[styles.page, { width: SCREEN_WIDTH }]}>
      {showBurnChip && (
        <Pressable
          onPress={data.onToggleCardioAdd}
          style={[
            styles.burnChip,
            data.addCardioToTarget && styles.burnChipOn,
          ]}
          accessibilityRole="button"
          accessibilityLabel={
            data.addCardioToTarget
              ? isArabic
                ? "تمت إضافة السعرات المحروقة إلى الهدف. اضغط للإزالة"
                : "Burned calories added to budget. Tap to remove"
              : isArabic
                ? "أضف السعرات المحروقة إلى الهدف"
                : "Add burned calories to your budget"
          }
        >
          <Ionicons
            name={data.addCardioToTarget ? "flame" : "flame-outline"}
            size={14}
            color={data.addCardioToTarget ? colors.mint : colors.gold}
          />
          <Text
            style={[
              styles.burnChipText,
              data.addCardioToTarget && { color: colors.mint },
            ]}
          >
            {data.addCardioToTarget
              ? isArabic
                ? `+${data.burnedKcal} سعرة محروقة في الهدف`
                : `+${data.burnedKcal} burned added`
              : isArabic
                ? `حرقت ${data.burnedKcal} — أضف للهدف؟`
                : `Burned ${data.burnedKcal} kcal — add to budget?`}
          </Text>
        </Pressable>
      )}
      <Pressable
        onPress={data.onToggleMode}
        style={styles.ringWrap}
        accessibilityRole="button"
        accessibilityLabel={
          isArabic
            ? "بدّل بين السعرات المتبقية والمستهلكة"
            : "Toggle between calories remaining and eaten"
        }
      >
        <CalorieRing
          target={data.target}
          eatenLow={data.eatenLow}
          eatenHigh={data.eatenHigh}
          size={220}
          mode={data.macroMode}
        />
      </Pressable>
      {dailyScore && (
        <View style={styles.dailyScoreWrap}>
          <HealthScorePill
            score={dailyScore.score}
            label={dailyScore.label}
            size="md"
            isArabic={isArabic}
          />
        </View>
      )}
      <Pressable onPress={data.onToggleMode} style={styles.tileRow}>
        <MacroTile
          label={isArabic ? "بروتين" : "Protein"}
          value={data.protein.value}
          target={data.protein.target}
          unit="g"
          tint={colors.gold}
          mode={tileMode}
        />
        <MacroTile
          label={isArabic ? "كارب" : "Carbs"}
          value={data.carbs.value}
          target={data.carbs.target}
          unit="g"
          tint={colors.mint}
          mode={tileMode}
        />
        <MacroTile
          label={isArabic ? "دهون" : "Fat"}
          value={data.fat.value}
          target={data.fat.target}
          unit="g"
          tint={colors.coral}
          mode={tileMode}
        />
      </Pressable>
    </View>
  );
});

const MacroTile = memo(function MacroTile({
  label,
  value,
  target,
  unit,
  tint,
  mode = "eaten",
}: {
  label: string;
  value: number;
  target: number;
  unit: string;
  tint: string;
  /** "eaten" shows value/target with eaten so far; "left" shows the
   *  remaining amount vs target. Progress bar always reflects eaten. */
  mode?: "eaten" | "left";
}) {
  const pct = target > 0 ? Math.round((value / target) * 100) : 0;
  const displayValue =
    mode === "left" ? Math.max(0, Math.round(target - value)) : value;
  return (
    <View style={styles.macroTile}>
      <Text style={[styles.macroValue, { color: tint }]}>
        {displayValue}
        <Text style={styles.macroUnit}>{unit}</Text>
      </Text>
      <Text style={styles.macroLabel}>
        {mode === "left" ? `${label} left` : label}
      </Text>
      <View style={styles.macroBarBg}>
        <View
          style={[
            styles.macroBarFill,
            { width: `${Math.min(100, pct)}%`, backgroundColor: tint },
          ]}
        />
      </View>
      <Text style={styles.macroPct}>{pct}%</Text>
    </View>
  );
});

// ────────────────────────────────────────────────────────────────────
// Page 1 — Wellness (micros + sleep summary)

const WellnessPage = memo(function WellnessPage({
  data,
  isArabic,
}: {
  data: WellnessData;
  isArabic: boolean;
}) {
  const sleep = data.sleep?.last_night;
  const recovery = data.sleep?.recovery;
  return (
    <View style={[styles.page, { width: SCREEN_WIDTH }]}>
      <View style={styles.tileRow}>
        <MacroTile
          label={isArabic ? "ألياف" : "Fiber"}
          value={data.fiber.value}
          target={data.fiber.target}
          unit="g"
          tint={colors.mint}
        />
        <MacroTile
          label={isArabic ? "سكر" : "Sugar"}
          value={data.sugar.value}
          target={data.sugar.target}
          unit="g"
          tint={colors.coral}
        />
        <MacroTile
          label={isArabic ? "صوديوم" : "Sodium"}
          value={data.sodium.value}
          target={data.sodium.target}
          unit="mg"
          tint={colors.gold}
        />
      </View>
      {sleep || recovery ? (
        <View style={styles.wellnessCard}>
          <Text style={styles.wellnessKicker}>
            {isArabic ? "النوم والتعافي" : "SLEEP · RECOVERY"}
          </Text>
          <View style={styles.wellnessRow}>
            {sleep ? (
              <View style={styles.wellnessStat}>
                <Ionicons name="moon" size={16} color={colors.mint} />
                <Text style={styles.wellnessValue}>
                  {formatHm(sleep.duration_minutes)}
                </Text>
                <Text style={styles.wellnessLabel}>
                  {isArabic ? "الليلة الماضية" : "Last night"}
                </Text>
              </View>
            ) : null}
            {recovery ? (
              <View style={styles.wellnessStat}>
                <Ionicons name="heart" size={16} color={colors.coral} />
                <Text style={styles.wellnessValue}>{recovery.score}</Text>
                <Text style={styles.wellnessLabel}>
                  {isArabic ? "التعافي" : "Recovery"}
                </Text>
              </View>
            ) : null}
            {data.sleep?.seven_day.avg_duration_minutes != null ? (
              <View style={styles.wellnessStat}>
                <Ionicons name="trending-up" size={16} color={colors.gold} />
                <Text style={styles.wellnessValue}>
                  {formatHm(data.sleep.seven_day.avg_duration_minutes)}
                </Text>
                <Text style={styles.wellnessLabel}>
                  {isArabic ? "متوسط ٧ أيام" : "7-day avg"}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      ) : (
        <View style={styles.wellnessCard}>
          <Text style={styles.wellnessKicker}>
            {isArabic ? "النوم" : "SLEEP"}
          </Text>
          <Text style={styles.placeholderNote}>
            {isArabic
              ? `تأتي بيانات النوم من ${Platform.OS === "ios" ? "Apple Health" : "Health Connect"} أو Oura أو Whoop. اربطها من الإعدادات.`
              : `Sleep data comes from ${Platform.OS === "ios" ? "Apple Health" : "Health Connect"}, Oura or Whoop. Connect one in Settings.`}
          </Text>
        </View>
      )}
    </View>
  );
});

// ────────────────────────────────────────────────────────────────────
// Page 2 — Activity (steps / burned / water)

const ActivityPage = memo(function ActivityPage({
  data,
  isArabic,
}: {
  data: ActivityData;
  isArabic: boolean;
}) {
  const waterPct =
    data.waterTarget > 0
      ? Math.min(100, Math.round((data.waterMl / data.waterTarget) * 100))
      : 0;
  return (
    <View style={[styles.page, { width: SCREEN_WIDTH }]}>
      <View style={styles.tileRow}>
        <View style={styles.activityTile}>
          <Ionicons name="walk" size={20} color={colors.mint} />
          <Text style={styles.activityValue}>
            {data.steps != null ? data.steps.toLocaleString() : "—"}
          </Text>
          <Text style={styles.activityLabel}>
            {isArabic ? "خطوات" : "Steps"}
          </Text>
        </View>
        <View style={styles.activityTile}>
          <Ionicons name="flame" size={20} color={colors.coral} />
          <Text style={styles.activityValue}>
            {data.burnedKcal != null ? Math.round(data.burnedKcal) : "—"}
          </Text>
          <Text style={styles.activityLabel}>
            {isArabic ? "محروقة" : "Burned"}
          </Text>
        </View>
      </View>
      {Platform.OS === "ios" ? (
        <Text style={styles.healthSource}>
          {isArabic
            ? "الخطوات والطاقة النشطة من Apple Health"
            : "Steps and active energy from Apple Health"}
        </Text>
      ) : null}
      <View style={styles.waterCard}>
        <View style={styles.waterHead}>
          <Ionicons name="water" size={22} color={colors.mint} />
          <Text style={styles.waterValue}>
            {(data.waterMl / 1000).toFixed(1)}L
            <Text style={styles.waterTarget}>
              {" "}
              / {(data.waterTarget / 1000).toFixed(1)}L
            </Text>
          </Text>
          <Pressable
            style={styles.waterAddBtn}
            onPress={data.onAddWater}
            accessibilityRole="button"
            accessibilityLabel={
              isArabic ? "أضف ٢٥٠ مل ماء" : "Add 250 ml of water"
            }
          >
            <Text style={styles.waterAddText}>+250ml</Text>
          </Pressable>
        </View>
        <View style={styles.waterBarBg}>
          <View style={[styles.waterBarFill, { width: `${waterPct}%` }]} />
        </View>
      </View>
      {/*
       * Inline resync CTA — always visible on today so the user has
       * a one-tap path to refresh Health data even when numbers are
       * populated but wrong (common when iPhone + Watch step counts
       * disagree and the daily_activity row is stale). Previous
       * version hid this unless both steps and burned were empty,
       * which made it impossible to recover from a bad sync.
       */}
      {data.isToday ? (
        <Pressable
          style={styles.resyncInline}
          onPress={data.onResyncHealth}
          disabled={data.healthSyncing}
          accessibilityRole="button"
          accessibilityState={{ busy: data.healthSyncing }}
          accessibilityLabel={
            isArabic ? "أعد مزامنة Apple Health" : "Resync Apple Health"
          }
          hitSlop={8}
        >
          {data.healthSyncing ? (
            <ActivityIndicator size="small" color={colors.gold} />
          ) : (
            <Ionicons name="refresh" size={14} color={colors.gold} />
          )}
          <Text style={styles.resyncInlineText}>
            {data.healthSyncing
              ? isArabic
                ? "جارٍ مزامنة Apple Health…"
                : "Syncing Apple Health…"
              : isArabic
                ? "أعد مزامنة Apple Health"
                : "Resync Apple Health"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
});

// ────────────────────────────────────────────────────────────────────
// Pending scans (Cal.ai "Recently uploaded" pattern)

function PendingScansSection({
  scans,
  t,
}: {
  scans: PendingScan[];
  t: (key: string, opts?: Record<string, string | number>) => string;
}) {
  return (
    <View style={styles.pendingWrap}>
      <Text style={styles.pendingHead}>
        {t("scan.plate.pending_uploaded_header")}
      </Text>
      <View style={{ gap: spacing.sm }}>
        {scans.map((s) => (
          <PendingScanCard key={s.localId} scan={s} t={t} />
        ))}
      </View>
    </View>
  );
}

function PendingScanCard({
  scan,
  t,
}: {
  scan: PendingScan;
  t: (key: string, opts?: Record<string, string | number>) => string;
}) {
  const ready = scan.status === "ready";
  const failed = scan.status === "failed";
  const busy = scan.status === "uploading" || scan.status === "analyzing";
  const onPress = () => {
    if (ready) {
      haptics.tap();
      router.push({
        pathname: "/scan/plate",
        params: { resume: scan.localId },
      });
    } else if (failed) {
      // Retry: drop the failed card from the store so Home doesn't
      // keep showing the error, then start fresh in the camera.
      // The old flow dropped the user into the camera with the
      // broken card still sitting on Home — confusing.
      haptics.warning();
      removeScanFromStore(scan.localId);
      router.push("/scan/plate");
    }
  };
  return (
    <Pressable
      style={styles.pendingCard}
      onPress={onPress}
      disabled={busy}
    >
      <View style={styles.pendingThumbWrap}>
        {scan.previewUri ? (
          <Image
            source={{ uri: scan.previewUri }}
            style={styles.pendingThumb}
            contentFit="cover"
            transition={120}
          />
        ) : (
          <View style={[styles.pendingThumb, styles.pendingThumbPh]}>
            <Ionicons name="restaurant" size={20} color={colors.dim} />
          </View>
        )}
        {busy ? (
          <View style={styles.pendingThumbOverlay}>
            <ActivityIndicator color={colors.gold} />
          </View>
        ) : null}
        {ready ? (
          <View style={[styles.pendingBadge, styles.pendingBadgeReady]}>
            <Ionicons name="checkmark" size={12} color={colors.bg} />
          </View>
        ) : null}
        {failed ? (
          <View style={[styles.pendingBadge, styles.pendingBadgeFailed]}>
            <Ionicons name="alert" size={12} color={colors.bg} />
          </View>
        ) : null}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.pendingTitle}>
          {ready
            ? t("scan.plate.pending_ready_title")
            : failed
              ? t("scan.plate.pending_failed_title")
              : t("scan.plate.pending_estimating")}
        </Text>
        <Text style={styles.pendingBody}>
          {ready
            ? t("scan.plate.pending_ready_body", {
                n: scan.items?.length ?? 0,
              })
            : failed
              ? scan.errorMessage ?? t("scan.plate.pending_failed_body")
              : t("scan.plate.pending_wait_body")}
        </Text>
      </View>
      {ready ? (
        <Ionicons name="chevron-forward" size={18} color={colors.gold} />
      ) : failed ? (
        // Explicit retry pill so users know tapping the card re-opens
        // the camera. Previously the retry action was invisible — only
        // a coral chevron hinted at it.
        <View style={styles.pendingRetryPill}>
          <Ionicons name="refresh" size={12} color={colors.coral} />
          <Text style={styles.pendingRetryText}>
            {t("scan.plate.pending_retry")}
          </Text>
        </View>
      ) : (
        <Pressable
          hitSlop={12}
          onPress={() => removeScanFromStore(scan.localId)}
          accessibilityRole="button"
          accessibilityLabel="Cancel upload"
        >
          <Ionicons name="close" size={18} color={colors.dim} />
        </Pressable>
      )}
    </Pressable>
  );
}

// ────────────────────────────────────────────────────────────────────
// Meal row — memoized so logging/editing one meal doesn't re-render all
// other rows in the slot. `group` references come from a useMemo in
// MealsList keyed to `items`, so they stay referentially stable until
// the ledger itself changes. `onItemTap` is the stable setSelectedMeal
// setter, so memo only breaks on actual data change.

const MealRow = memo(function MealRow({
  group,
  isLast,
  onItemTap,
}: {
  group: MealGroup;
  isLast: boolean;
  onItemTap: (items: MealItemRow[]) => void;
}) {
  const total = group.items.reduce(
    (acc, it) => acc + Math.round((it.kcal_low + it.kcal_high) / 2),
    0
  );
  const primary = group.items[0]!;
  const extraCount = group.items.length - 1;
  const displayName =
    extraCount > 0 ? `${primary.name} + ${extraCount} more` : primary.name;
  return (
    <Pressable
      onPress={() => onItemTap(group.items)}
      style={[styles.mealItemRow, !isLast && styles.mealRowDivider]}
      accessibilityRole="button"
      accessibilityLabel={`${displayName}, ${total} kcal. Tap for details`}
    >
      {group.photoUrl ? (
        <Image
          source={photoSource(group.photoUrl)}
          style={styles.mealItemThumb}
          contentFit="cover"
          transition={120}
        />
      ) : null}
      <Text style={styles.mealItemName} numberOfLines={1}>
        {displayName}
      </Text>
      <Text style={styles.mealItemMeta}>{total} kcal</Text>
      <Ionicons
        name="chevron-forward"
        size={14}
        color={colors.dim}
        style={{ marginLeft: 2 }}
      />
    </Pressable>
  );
});

// ────────────────────────────────────────────────────────────────────
// Meals list

function MealsList({
  totals,
  plannedItems,
  expanded,
  onToggle,
  onItemTap,
  isToday,
  isArabic,
}: {
  totals: LedgerDayResponse["totals"] | undefined;
  plannedItems: NonNullable<LedgerDayResponse["planned_items"]>;
  expanded: Set<string>;
  onToggle: (slot: string) => void;
  onItemTap: (items: MealItemRow[]) => void;
  isToday: boolean;
  isArabic: boolean;
}) {
  const items = totals?.items ?? [];
  const usePlanned = !isToday && plannedItems.length > 0;
  // Bucket items by slot once, and memoize the plate-scan grouping so
  // an unrelated parent re-render doesn't rebuild a Map for every slot.
  const bySlot = useMemo(() => {
    const out = new Map<string, { items: MealItemRow[]; groups: MealGroup[] }>();
    for (const slot of SLOTS) {
      const slotItems = items.filter((it) => it.meal_slot === slot);
      out.set(slot, { items: slotItems, groups: groupMealItems(slotItems) });
    }
    return out;
  }, [items]);
  return (
    <View style={styles.mealsWrap}>
      <View style={styles.mealsHeadRow}>
        <Text style={styles.mealsHead}>
          {usePlanned
            ? isArabic
              ? "الوجبات المخططة"
              : "Planned meals"
            : isArabic
              ? "وجبات اليوم"
              : "Today's meals"}
        </Text>
      </View>
      <View style={styles.mealsCard}>
        {SLOTS.map((slot, i) => {
          const meta = SLOT_META[slot];
          const slotData = bySlot.get(slot);
          const slotItems = slotData?.items ?? [];
          const slotGroups = slotData?.groups ?? [];
          const slotPlanned = usePlanned
            ? plannedItems.filter((p) => p.slot === slot)
            : [];
          const displayCount = usePlanned ? slotPlanned.length : slotItems.length;
          const displayKcal = usePlanned
            ? Math.round(
                slotPlanned.reduce(
                  (s, p) => s + (p.kcal_low + p.kcal_high) / 2,
                  0
                )
              )
            : Math.round(
                slotItems.reduce(
                  (s, it) => s + (it.kcal_low + it.kcal_high) / 2,
                  0
                )
              );
          const displayProtein = usePlanned
            ? Math.round(
                slotPlanned.reduce(
                  (s, p) => s + (p.protein_g_low + p.protein_g_high) / 2,
                  0
                )
              )
            : Math.round(
                slotItems.reduce(
                  (s, it) => s + (it.protein_g_low + it.protein_g_high) / 2,
                  0
                )
              );
          const isExpanded = expanded.has(slot);
          return (
            <View key={slot}>
              <Pressable
                style={[
                  styles.mealRow,
                  i < SLOTS.length - 1 && !isExpanded && styles.mealRowDivider,
                ]}
                onPress={() => onToggle(slot)}
                accessibilityRole="button"
                accessibilityState={{ expanded: isExpanded }}
                accessibilityLabel={`${isArabic ? meta.ar : capitalize(meta.en.toLowerCase())}, ${displayCount} ${displayCount === 1 ? "item" : "items"}`}
              >
                <View
                  style={[
                    styles.mealIcon,
                    { backgroundColor: meta.tint + "22" },
                  ]}
                >
                  <Ionicons name={meta.icon} size={16} color={meta.tint} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.mealName}>
                    {isArabic
                      ? meta.ar
                      : capitalize(meta.en.toLowerCase())}
                  </Text>
                  <Text style={styles.mealMeta}>
                    {displayCount === 0
                      ? isToday
                        ? isArabic
                          ? "لم يُسجّل بعد"
                          : "Not logged"
                        : isArabic
                          ? "لا شيء"
                          : "Nothing"
                      : `${displayKcal} kcal · P${displayProtein}g · ${displayCount}`}
                  </Text>
                </View>
                <Ionicons
                  name={isExpanded ? "chevron-up" : "chevron-forward"}
                  size={18}
                  color={colors.dim}
                />
              </Pressable>
              {isExpanded ? (
                <View style={styles.mealDrawer}>
                  {/* Item list (real logs OR planned preview). Empty
                      state renders a single dim line inside the drawer
                      so the user can still see the recommendation CTA
                      below it. */}
                  {(usePlanned ? slotPlanned : slotItems).length === 0 ? (
                    <View style={styles.mealEmptyRow}>
                      <Text style={styles.mealEmptyText}>
                        {isArabic
                          ? "لا شيء بعد"
                          : "Nothing logged yet"}
                      </Text>
                    </View>
                  ) : !usePlanned ? (
                    // Roll up plate-scan items sharing a scan_id into a
                    // single meal card. A user thinks of "chicken and
                    // rice with a side salad" as one meal, not three
                    // rows. Non-plate items (manual, voice, barcode)
                    // stay as individual rows.
                    //
                    // Every meal row opens the detail sheet (photo +
                    // macros + delete). Previously plate-scan groups
                    // routed to the /scan/plate review screen, which
                    // showed no photo and offered a distracting
                    // "log again" action for a meal that was already
                    // in the ledger.
                    slotGroups.map((group, idx, arr) => (
                      <MealRow
                        key={group.key}
                        group={group}
                        isLast={idx === arr.length - 1}
                        onItemTap={onItemTap}
                      />
                    ))
                  ) : (
                    slotPlanned.map((p, idx) => (
                      <View
                        key={`p-${slot}-${idx}`}
                        style={[
                          styles.mealItemRow,
                          styles.plannedRow,
                          idx < slotPlanned.length - 1 &&
                            styles.mealRowDivider,
                        ]}
                      >
                        <View style={styles.plannedBadge}>
                          <Text style={styles.plannedBadgeText}>
                            {isArabic ? "مخططة" : "PLANNED"}
                          </Text>
                        </View>
                        <Text
                          style={[styles.mealItemName, styles.plannedText]}
                          numberOfLines={1}
                        >
                          {p.name}
                        </Text>
                        <Text
                          style={[styles.mealItemMeta, styles.plannedText]}
                        >
                          {Math.round((p.kcal_low + p.kcal_high) / 2)} kcal
                        </Text>
                      </View>
                    ))
                  )}
                  {/* Recommendation CTA — hidden for planned-preview
                      days (that's the meal-plan editor's job) and for
                      non-today views (recs are always for today). */}
                  {isToday && !usePlanned ? (
                    <Pressable
                      style={styles.recBtn}
                      onPress={() =>
                        router.push({
                          pathname: "/meals-suggest",
                          params: { slot },
                        })
                      }
                    >
                      <Ionicons
                        name="sparkles"
                        size={14}
                        color={colors.gold}
                      />
                      <Text style={styles.recBtnText}>
                        {isArabic
                          ? "احصل على توصيات"
                          : "Get recommendations"}
                      </Text>
                      <Ionicons
                        name="chevron-forward"
                        size={14}
                        color={colors.gold}
                      />
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })}
        {/* Unslotted items — fallback so a log that didn't specify a
            slot (older paths, voice-log with no slot picker) still
            shows up somewhere instead of vanishing. */}
        {(() => {
          const unslotted = items.filter(
            (it) => !it.meal_slot || !SLOTS.includes(it.meal_slot)
          );
          if (unslotted.length === 0 || usePlanned) return null;
          const otherKey = "__other";
          const isExpanded = expanded.has(otherKey);
          const otherKcal = Math.round(
            unslotted.reduce(
              (s, it) => s + (it.kcal_low + it.kcal_high) / 2,
              0
            )
          );
          return (
            <View>
              <View style={styles.mealRowDivider} />
              <Pressable
                style={styles.mealRow}
                onPress={() => onToggle(otherKey)}
              >
                <View
                  style={[
                    styles.mealIcon,
                    { backgroundColor: colors.dim + "22" },
                  ]}
                >
                  <Ionicons
                    name="ellipsis-horizontal"
                    size={16}
                    color={colors.dim}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.mealName}>
                    {isArabic ? "أخرى" : "Other"}
                  </Text>
                  <Text style={styles.mealMeta}>
                    {`${otherKcal} kcal · ${unslotted.length}`}
                  </Text>
                </View>
                <Ionicons
                  name={isExpanded ? "chevron-up" : "chevron-forward"}
                  size={18}
                  color={colors.dim}
                />
              </Pressable>
              {isExpanded
                ? unslotted.map((it, idx) => (
                    <View
                      key={it.id}
                      style={[
                        styles.mealItemRow,
                        idx < unslotted.length - 1 && styles.mealRowDivider,
                      ]}
                    >
                      <Text style={styles.mealItemName} numberOfLines={1}>
                        {it.name}
                      </Text>
                      <Text style={styles.mealItemMeta}>
                        {Math.round((it.kcal_low + it.kcal_high) / 2)} kcal
                      </Text>
                    </View>
                  ))
                : null}
            </View>
          );
        })()}
      </View>
    </View>
  );
}

// ────────────────────────────────────────────────────────────────────
// Report card + Wrapped card + Streak card (compact footer versions)

function ReportCard({
  meta,
  isPro,
  isArabic,
  t,
}: {
  meta: { week_index: number; total_weeks: number } | null;
  isPro: boolean;
  isArabic: boolean;
  t: (key: string) => string;
}) {
  return (
    <Pressable
      style={styles.footerCard}
      onPress={() => router.push("/report")}
    >
      <View style={[styles.footerRule, { backgroundColor: colors.gold }]} />
      <View style={{ flex: 1 }}>
        <Text style={styles.footerKicker}>
          {meta
            ? isArabic
              ? `أسبوع ${meta.week_index} من ${meta.total_weeks}`
              : `WEEK ${meta.week_index} OF ${meta.total_weeks}`
            : isArabic
              ? "خطة الـ٩٠ يومًا"
              : "90-DAY PLAN"}
        </Text>
        <Text style={styles.footerTitle}>
          {meta
            ? isArabic
              ? "افتح خطتك"
              : "Open your plan"
            : isPro
              ? isArabic
                ? "افتح خطتك"
                : "Unlock your plan"
              : isArabic
                ? "احصل على خطتك"
                : "Get your plan"}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={20} color={colors.dim} />
    </Pressable>
  );
}

function WrappedCard({ isArabic }: { isArabic: boolean }) {
  return (
    <Pressable
      style={styles.footerCard}
      onPress={() => router.push("/weekly-wrapped")}
    >
      <View style={[styles.footerRule, { backgroundColor: colors.mint }]} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.footerKicker, { color: colors.mint }]}>
          {isArabic ? "الملخص الأسبوعي" : "WEEKLY WRAPPED"}
        </Text>
        <Text style={styles.footerTitle}>
          {isArabic ? "ماذا حدث الأسبوع الماضي" : "Last week at a glance"}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={20} color={colors.dim} />
    </Pressable>
  );
}

function StreakCardCompact({
  streak,
  onTap,
  isArabic,
}: {
  streak: StreakResponse;
  onTap: () => void;
  isArabic: boolean;
}) {
  // "At risk" = current streak worth protecting (≥2) but today isn't
  // covered yet. Signals to the user that a quick log will keep it.
  const atRisk =
    streak.current_days >= 2 && streak.todays_status === "not_yet";
  const nextMilestone = nextStreakMilestone(streak.current_days);
  const dayLetters = isArabic
    ? ["إ", "ث", "ر", "خ", "ج", "س", "ح"] // Mon..Sun in Arabic
    : ["M", "T", "W", "T", "F", "S", "S"];
  return (
    <Pressable
      style={[styles.footerCard, atRisk && styles.streakCardAtRisk]}
      onPress={onTap}
      accessibilityRole="button"
      accessibilityLabel={
        isArabic
          ? `سلسلة ${streak.current_days} ${streak.current_days === 1 ? "يوم" : "أيام"}${atRisk ? "، في خطر" : ""}. اضغط للتفاصيل`
          : `Streak ${streak.current_days} ${streak.current_days === 1 ? "day" : "days"}${atRisk ? ", at risk" : ""}. Tap for details`
      }
    >
      <View
        style={[
          styles.footerRule,
          { backgroundColor: atRisk ? colors.coral : colors.gold },
        ]}
      />
      <View style={{ flex: 1 }}>
        <Text
          style={[
            styles.footerKicker,
            { color: atRisk ? colors.coral : colors.gold },
          ]}
        >
          {isArabic
            ? atRisk
              ? "السلسلة · في خطر"
              : "السلسلة"
            : atRisk
              ? "STREAK · AT RISK"
              : "STREAK"}
        </Text>
        <Text style={styles.footerTitle}>
          {isArabic
            ? `${streak.current_days} ${streak.current_days === 1 ? "يوم" : "أيام"}`
            : `${streak.current_days} ${streak.current_days === 1 ? "day" : "days"}`}
        </Text>
        {streak.week_days && streak.week_days.length > 0 ? (
          <View style={styles.streakDotRow}>
            {streak.week_days.map((d, i) => (
              <View key={d.day_key} style={styles.streakDotCol}>
                <View
                  style={[
                    styles.streakDot,
                    d.covered && styles.streakDotCovered,
                    d.is_today && !d.covered && styles.streakDotToday,
                    d.is_future && styles.streakDotFuture,
                  ]}
                />
                <Text
                  style={[
                    styles.streakDotLabel,
                    d.is_today && { color: colors.ink },
                  ]}
                >
                  {dayLetters[i]}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        {nextMilestone ? (
          <Text style={styles.streakNext}>
            {isArabic
              ? `${nextMilestone.daysAway} ${
                  nextMilestone.daysAway === 1 ? "يوم" : "أيام"
                } إلى ${nextMilestone.labelAr}`
              : `${nextMilestone.daysAway} ${
                  nextMilestone.daysAway === 1 ? "day" : "days"
                } to ${nextMilestone.labelEn}`}
          </Text>
        ) : streak.current_days >= 365 ? (
          <Text style={styles.streakNext}>
            {isArabic ? "🌟 هواء نادر" : "🌟 Rare air"}
          </Text>
        ) : null}
      </View>
      <Ionicons name="chevron-forward" size={20} color={colors.dim} />
    </Pressable>
  );
}

// Streak milestone ladder — must match lib/badges.ts (streak_7d /
// _30d / _100d / _365d). Returned label is displayed on the compact
// card so users see "X days to Silver" without opening the sheet.
function nextStreakMilestone(
  current: number
): { daysAway: number; labelEn: string; labelAr: string } | null {
  const ladder: { threshold: number; en: string; ar: string }[] = [
    { threshold: 7, en: "Bronze badge", ar: "شارة برونزية" },
    { threshold: 30, en: "Silver badge", ar: "شارة فضية" },
    { threshold: 100, en: "Gold badge", ar: "شارة ذهبية" },
    { threshold: 365, en: "Platinum badge", ar: "شارة بلاتينية" },
  ];
  for (const m of ladder) {
    if (current < m.threshold) {
      return { daysAway: m.threshold - current, labelEn: m.en, labelAr: m.ar };
    }
  }
  return null;
}

// ────────────────────────────────────────────────────────────────────
// Streak sheet (bottom modal)

function StreakSheet({
  open,
  onClose,
  streak,
  onFreeze,
  isArabic,
}: {
  open: boolean;
  onClose: () => void;
  streak: StreakResponse | null;
  onFreeze: () => void;
  isArabic: boolean;
}) {
  if (!streak) return null;
  return (
    <Modal
      visible={open}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable style={styles.sheetBg} onPress={onClose}>
        <Pressable style={styles.sheetCard} onPress={() => {}}>
          <View style={styles.sheetHandle} />
          <Text style={styles.sheetKicker}>
            {isArabic ? "سلسلتك" : "YOUR STREAK"}
          </Text>
          <Text style={styles.sheetBig}>{streak.current_days}</Text>
          <Text style={styles.sheetUnit}>
            {isArabic ? "أيام متتالية" : "consecutive days"}
          </Text>
          <View style={styles.sheetStatsRow}>
            <View style={styles.sheetStat}>
              <Text style={styles.sheetStatValue}>
                {streak.days_this_week}/7
              </Text>
              <Text style={styles.sheetStatLabel}>
                {isArabic ? "هذا الأسبوع" : "This week"}
              </Text>
            </View>
            <View style={styles.sheetStat}>
              <Text style={styles.sheetStatValue}>{streak.longest_days}</Text>
              <Text style={styles.sheetStatLabel}>
                {isArabic ? "الأفضل" : "Best"}
              </Text>
            </View>
            <View style={styles.sheetStat}>
              <View style={styles.sheetFreezeRow}>
                {Array.from({ length: streak.freezes_monthly_budget }).map(
                  (_, i) => {
                    const filled = i < streak.freezes_available_this_month;
                    return (
                      <Ionicons
                        key={i}
                        name="snow"
                        size={18}
                        color={filled ? colors.gold : colors.line}
                      />
                    );
                  }
                )}
              </View>
              <Text style={styles.sheetStatLabel}>
                {isArabic ? "تجميدات هذا الشهر" : "Freezes this month"}
              </Text>
            </View>
          </View>
          {streak.freezes_available_this_month > 0 &&
          streak.freezable_days.length > 0 ? (
            <Pressable style={styles.sheetFreezeBtn} onPress={onFreeze}>
              <Ionicons name="snow" size={16} color={colors.bg} />
              <Text style={styles.sheetFreezeText}>
                {isArabic
                  ? `تجميد ${streak.freezable_days[0]}`
                  : `Freeze ${streak.freezable_days[0]}`}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            style={styles.sheetBadgesBtn}
            onPress={() => {
              onClose();
              router.push("/achievements" as never);
            }}
          >
            <Ionicons name="trophy" size={14} color={colors.gold} />
            <Text style={styles.sheetBadgesText}>
              {isArabic ? "عرض الإنجازات" : "View achievements"}
            </Text>
          </Pressable>
          <Pressable style={styles.sheetCloseBtn} onPress={onClose}>
            <Text style={styles.sheetCloseText}>
              {isArabic ? "إغلاق" : "Close"}
            </Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ────────────────────────────────────────────────────────────────────
// Anniversary modal

function AnniversaryModal({
  badge,
  streakDays,
  mealCount,
  onDismiss,
  t,
  isArabic,
}: {
  badge: "anniv_30d" | "anniv_60d" | "anniv_90d" | null;
  streakDays: number;
  mealCount: number;
  onDismiss: () => void;
  t: (key: string, opts?: Record<string, string | number>) => string;
  isArabic: boolean;
}) {
  if (!badge) return null;
  const days = badge === "anniv_30d" ? 30 : badge === "anniv_60d" ? 60 : 90;
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={onDismiss}
    >
      <View style={styles.annivBg}>
        <View style={styles.annivCard}>
          <Text style={styles.annivKicker}>
            {isArabic ? "إنجاز" : "MILESTONE"}
          </Text>
          <Text style={styles.annivBig}>{days}</Text>
          <Text style={styles.annivUnit}>
            {isArabic ? "أيام مع SE7A" : "DAYS WITH SE7A"}
          </Text>
          <View style={styles.annivRule} />
          <View style={styles.annivStatsRow}>
            <View style={styles.annivStat}>
              <Text style={styles.annivStatValue}>{streakDays}</Text>
              <Text style={styles.annivStatLabel}>
                {isArabic ? "سلسلة" : "STREAK"}
              </Text>
            </View>
            <View style={styles.annivStat}>
              <Text style={styles.annivStatValue}>{mealCount}</Text>
              <Text style={styles.annivStatLabel}>
                {isArabic ? "وجبات اليوم" : "TODAY MEALS"}
              </Text>
            </View>
          </View>
          <Pressable style={styles.annivCta} onPress={onDismiss}>
            <Text style={styles.annivCtaText}>
              {isArabic ? "متابعة" : "Continue"}
            </Text>
          </Pressable>
          <Pressable
            hitSlop={8}
            onPress={() =>
              Share.share({
                message: isArabic
                  ? `${days} يومًا مع SE7A 🔥`
                  : `${days} days with SE7A 🔥`,
              })
            }
          >
            <Text style={styles.annivShareText}>
              {isArabic ? "شارك" : "Share"}
            </Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

// ────────────────────────────────────────────────────────────────────
// Helpers

function midOf(range?: { low: number; high: number } | null): number {
  if (!range) return 0;
  return (range.low + range.high) / 2;
}

/**
 * Roll up meal_items sharing a scan_id into a single group so a plate
 * scan that produced (chicken, rice, salad) renders as one card
 * instead of three. Non-scan items (manual, voice, barcode) each
 * become their own group so nothing gets lost.
 */
interface MealGroup {
  key: string;
  scanId: string | null;
  source: string;
  photoUrl: string | null;
  items: MealItemRow[];
}

function groupMealItems(items: MealItemRow[]): MealGroup[] {
  const groups: MealGroup[] = [];
  const byScan = new Map<string, MealGroup>();
  for (const it of items) {
    // Only fold together items from the SAME plate scan. Menu-scan
    // items technically share a scan_id too but represent separate
    // dishes the user chose to log — keep those distinct.
    if (it.scan_id && it.source === "plate_scan") {
      const existing = byScan.get(it.scan_id);
      if (existing) {
        existing.items.push(it);
      } else {
        const group: MealGroup = {
          key: `scan-${it.scan_id}`,
          scanId: it.scan_id,
          source: it.source,
          photoUrl: it.photo_url ?? null,
          items: [it],
        };
        byScan.set(it.scan_id, group);
        groups.push(group);
      }
    } else {
      groups.push({
        key: `item-${it.id}`,
        scanId: it.scan_id ?? null,
        source: it.source,
        photoUrl: it.photo_url ?? null,
        items: [it],
      });
    }
  }
  return groups;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatHm(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return `${h}h ${m}m`;
}

function formatHms(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.max(0, seconds % 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatFastElapsed(startedAt: string): string {
  const now = Date.now();
  const start = new Date(startedAt).getTime();
  const min = Math.max(0, Math.floor((now - start) / 60000));
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h}h ${m}m`;
}

function isWrappedWindow(d: Date): boolean {
  const dow = d.getDay(); // 0=Sun ... 6=Sat
  return dow >= 1 && dow <= 3; // Mon-Wed
}

/**
 * Splice optimistic just-logged items into an existing LedgerDayResponse
 * so the ring can update within a frame of the log screen navigating
 * back. Recomputes totals by summing every field the pager reads. The
 * fresh server ledger arrives via setLedger(ledgerRes) shortly after.
 */
function mergePendingIntoLedger(
  prev: LedgerDayResponse,
  pending: ReturnType<typeof peekOptimisticLogItems>
): LedgerDayResponse {
  if (pending.length === 0) return prev;
  const nowIso = new Date().toISOString();
  let nextId = -1;
  const injected = pending.map((p) => ({
    id: nextId--,
    name: p.name ?? "logged item",
    portion_estimate: p.portion_estimate ?? null,
    source: p.source ?? "optimistic",
    confidence: p.confidence ?? null,
    // Preserve the item's own eaten_at so dedup vs server response
    // works. Only fall back to now for items that somehow slipped in
    // without one (older paths).
    eaten_at: p.eaten_at ?? nowIso,
    meal_slot: (p.meal_slot ?? null) as MealSlot | null,
    // Carry through scan_id + photo_url when the optimistic item has
    // them (plate / menu scan paths). Previously these were hardcoded
    // null here, which:
    //   - broke the Home thumbnail (photo_url dropped at merge)
    //   - broke scan-group collapsing (groupMealItems folds by scan_id,
    //     and null scan_ids can't collapse with server rows later)
    scan_id: p.scan_id ?? null,
    photo_url: p.photo_url ?? null,
    kcal_low: p.kcal_low,
    kcal_high: p.kcal_high,
    protein_g_low: p.protein_g_low,
    protein_g_high: p.protein_g_high,
    carb_g_low: p.carb_g_low,
    carb_g_high: p.carb_g_high,
    fat_g_low: p.fat_g_low,
    fat_g_high: p.fat_g_high,
    sodium_mg_low: p.sodium_mg_low ?? null,
    sodium_mg_high: p.sodium_mg_high ?? null,
    fiber_g_low: p.fiber_g_low ?? null,
    fiber_g_high: p.fiber_g_high ?? null,
    sugar_g_low: p.sugar_g_low ?? null,
    sugar_g_high: p.sugar_g_high ?? null,
    saturated_fat_g_low: p.saturated_fat_g_low ?? null,
    saturated_fat_g_high: p.saturated_fat_g_high ?? null,
  }));
  const items = [...prev.totals.items, ...injected];
  const sum = (
    getter: (
      it: (typeof items)[number]
    ) => { low: number; high: number } | null
  ) => {
    let low = 0;
    let high = 0;
    for (const it of items) {
      const r = getter(it);
      if (r) {
        low += r.low;
        high += r.high;
      }
    }
    return { low, high };
  };
  return {
    ...prev,
    totals: {
      items,
      kcal: sum((it) => ({ low: it.kcal_low, high: it.kcal_high })),
      protein_g: sum((it) => ({ low: it.protein_g_low, high: it.protein_g_high })),
      carb_g: sum((it) => ({ low: it.carb_g_low, high: it.carb_g_high })),
      fat_g: sum((it) => ({ low: it.fat_g_low, high: it.fat_g_high })),
      sodium_mg: sum((it) =>
        it.sodium_mg_low != null && it.sodium_mg_high != null
          ? { low: it.sodium_mg_low, high: it.sodium_mg_high }
          : null
      ),
      fiber_g: sum((it) =>
        it.fiber_g_low != null && it.fiber_g_high != null
          ? { low: it.fiber_g_low, high: it.fiber_g_high }
          : null
      ),
      sugar_g: sum((it) =>
        it.sugar_g_low != null && it.sugar_g_high != null
          ? { low: it.sugar_g_low, high: it.sugar_g_high }
          : null
      ),
      saturated_fat_g: sum((it) =>
        it.saturated_fat_g_low != null && it.saturated_fat_g_high != null
          ? { low: it.saturated_fat_g_low, high: it.saturated_fat_g_high }
          : null
      ),
    },
  };
}

// ────────────────────────────────────────────────────────────────────
// Loading skeleton — avoids a dead full-screen spinner on cold start.

function HomeSkeleton() {
  const pulse = useRef(new Animated.Value(0.4)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.85, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.4, duration: 700, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  const Row = ({ w, h, radius: r = 8 }: { w: number | string; h: number; radius?: number }) => (
    <Animated.View
      style={{
        width: w as number,
        height: h,
        borderRadius: r,
        backgroundColor: colors.panel2,
        opacity: pulse,
      }}
    />
  );

  return (
    <View style={skeletonStyles.wrap}>
      <View style={skeletonStyles.headerRow}>
        <Row w={140} h={14} />
        <Row w={36} h={36} radius={18} />
      </View>
      <View style={skeletonStyles.ringWrap}>
        <Animated.View
          style={[skeletonStyles.ring, { opacity: pulse }]}
        />
      </View>
      <View style={skeletonStyles.mealsHead}>
        <Row w={120} h={11} />
      </View>
      <View style={skeletonStyles.meals}>
        <View style={skeletonStyles.mealRow}>
          <Row w={44} h={44} radius={10} />
          <View style={{ gap: 6, flex: 1 }}>
            <Row w="60%" h={12} />
            <Row w="40%" h={10} />
          </View>
        </View>
        <View style={skeletonStyles.mealRow}>
          <Row w={44} h={44} radius={10} />
          <View style={{ gap: 6, flex: 1 }}>
            <Row w="70%" h={12} />
            <Row w="35%" h={10} />
          </View>
        </View>
      </View>
    </View>
  );
}

const skeletonStyles = StyleSheet.create({
  wrap: { flex: 1, paddingHorizontal: 20, paddingTop: 12, gap: 20 },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 4,
  },
  ringWrap: { alignItems: "center", marginVertical: 20 },
  ring: {
    width: 220,
    height: 220,
    borderRadius: 110,
    borderWidth: 18,
    borderColor: colors.panel2,
  },
  mealsHead: { marginTop: 4 },
  meals: { gap: 14 },
  mealRow: { flexDirection: "row", alignItems: "center", gap: 12 },
});

// ────────────────────────────────────────────────────────────────────
// Styles

const styles = StyleSheet.create({
  shell: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  // Header
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  headerLogo: {
    color: colors.gold,
    fontFamily: font.displayBold,
    fontSize: 22,
    letterSpacing: 1.5,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  fastingPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.gold + "18",
    borderWidth: 1,
    borderColor: colors.gold,
  },
  fastingPillText: {
    color: colors.gold,
    fontFamily: font.bodyBold,
    fontSize: 11,
  },
  planPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  planPillText: {
    color: colors.dim,
    fontFamily: font.bodyBold,
    fontSize: 11,
    letterSpacing: 0.5,
  },
  planPillArrow: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 11,
  },
  streakChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  streakChipText: {
    color: colors.ink,
    fontFamily: font.bodyBold,
    fontSize: 12,
  },
  avatarBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
  // "Jump back to today" pill — shows only when viewing a non-today
  // date so users can bail out of past/future browsing in one tap.
  todayPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "center",
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.gold + "55",
    backgroundColor: colors.gold + "10",
    marginTop: 4,
    marginBottom: 8,
  },
  todayPillText: {
    fontFamily: font.mono,
    fontSize: 11,
    color: colors.gold,
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  // Ramadan banner
  ramadanBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.gold + "12",
    borderWidth: 1,
    borderColor: colors.gold + "44",
  },
  ramadanKicker: {
    color: colors.gold,
    fontFamily: font.bodyBold,
    fontSize: 10,
    letterSpacing: 1,
  },
  // Trial-ending banner (mirrors Ramadan banner visuals for consistency)
  trialBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.gold + "12",
    borderWidth: 1,
    borderColor: colors.gold + "44",
  },
  trialKicker: {
    color: colors.gold,
    fontFamily: font.bodyBold,
    fontSize: 10,
    letterSpacing: 1,
  },
  trialBody: {
    color: colors.ink,
    fontFamily: font.body,
    fontSize: 13,
    marginTop: 2,
  },
  ramadanBody: {
    color: colors.ink,
    fontFamily: font.body,
    fontSize: 13,
    marginTop: 2,
  },
  // Date strip
  dateStrip: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
  },
  dateCell: {
    alignItems: "center",
    gap: 6,
    flex: 1,
  },
  dateLabel: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 11,
    letterSpacing: 0.5,
  },
  dateLabelSelected: {
    color: colors.gold,
    fontFamily: font.bodyBold,
  },
  dateLabelToday: {
    color: colors.ink,
    fontFamily: font.bodyBold,
  },
  dateCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
  dateCircleSelected: {
    borderColor: colors.gold,
    backgroundColor: colors.gold + "18",
  },
  dateDay: {
    color: colors.ink,
    fontFamily: font.bodyBold,
    fontSize: 14,
  },
  dateDaySelected: {
    color: colors.gold,
  },
  // Day status chip
  dayChipRow: {
    flexDirection: "row",
    justifyContent: "center",
    paddingBottom: spacing.sm,
  },
  dayChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  dayChipText: {
    color: colors.dim,
    fontFamily: font.mono,
    fontSize: 10,
    letterSpacing: 0.5,
  },
  // Pager
  page: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.md,
  },
  ringWrap: {
    alignItems: "center",
    paddingVertical: spacing.sm,
  },
  dailyScoreWrap: {
    alignItems: "center",
    marginTop: -spacing.sm,
    marginBottom: spacing.sm,
  },
  burnChip: {
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.gold,
    backgroundColor: "rgba(246,183,60,0.08)",
    marginBottom: spacing.sm,
  },
  burnChipOn: {
    borderColor: colors.mint,
    backgroundColor: "rgba(80,200,160,0.08)",
  },
  burnChipText: {
    fontFamily: font.mono,
    fontSize: 12,
    color: colors.gold,
    letterSpacing: 0.3,
  },
  dotsRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 6,
    paddingVertical: spacing.sm,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.line,
  },
  dotActive: {
    backgroundColor: colors.gold,
    width: 18,
  },
  // Tile row
  tileRow: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  macroTile: {
    flex: 1,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: 6,
  },
  macroValue: {
    fontFamily: font.displayBold,
    fontSize: 22,
  },
  macroUnit: {
    fontFamily: font.body,
    fontSize: 12,
    color: colors.dim,
  },
  macroLabel: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 11,
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  macroBarBg: {
    height: 4,
    backgroundColor: colors.line,
    borderRadius: 2,
    overflow: "hidden",
  },
  macroBarFill: {
    height: 4,
    borderRadius: 2,
  },
  macroPct: {
    color: colors.dim,
    fontFamily: font.mono,
    fontSize: 10,
    textAlign: "right",
  },
  // Wellness
  wellnessCard: {
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  wellnessKicker: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 10,
    letterSpacing: 1.5,
  },
  wellnessRow: {
    flexDirection: "row",
    gap: spacing.md,
  },
  wellnessStat: {
    flex: 1,
    alignItems: "flex-start",
    gap: 4,
  },
  wellnessValue: {
    color: colors.ink,
    fontFamily: font.displayBold,
    fontSize: 18,
  },
  wellnessLabel: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 10,
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  placeholderNote: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 12,
  },
  // Activity
  activityTile: {
    flex: 1,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: 6,
  },
  activityValue: {
    color: colors.ink,
    fontFamily: font.displayBold,
    fontSize: 22,
  },
  activityLabel: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 11,
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  waterCard: {
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  waterHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  waterValue: {
    flex: 1,
    color: colors.ink,
    fontFamily: font.displayBold,
    fontSize: 20,
  },
  waterTarget: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 13,
  },
  waterAddBtn: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.mint + "22",
    borderWidth: 1,
    borderColor: colors.mint,
  },
  waterAddText: {
    color: colors.mint,
    fontFamily: font.bodyBold,
    fontSize: 12,
  },
  waterBarBg: {
    height: 6,
    backgroundColor: colors.line,
    borderRadius: 3,
    overflow: "hidden",
  },
  waterBarFill: {
    height: 6,
    backgroundColor: colors.mint,
    borderRadius: 3,
  },
  healthSource: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 12,
    textAlign: "center",
    marginTop: spacing.sm,
  },
  resyncInline: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: spacing.sm,
    marginTop: spacing.lg,
    alignSelf: "center",
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 999,
    paddingHorizontal: spacing.md,
  },
  resyncInlineText: {
    color: colors.gold,
    fontFamily: font.monoBold,
    fontSize: 12,
    letterSpacing: 0.4,
  },
  // Meals
  mealsWrap: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
  },
  mealsHeadRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
  },
  mealsHead: {
    color: colors.ink,
    fontFamily: font.displayBold,
    fontSize: 16,
  },
  mealsCard: {
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    overflow: "hidden",
  },
  mealRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  mealRowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  mealIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  mealName: {
    color: colors.ink,
    fontFamily: font.bodyBold,
    fontSize: 14,
  },
  mealMeta: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 12,
    marginTop: 2,
  },
  mealItemRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.md + 32 + spacing.sm,
  },
  mealItemThumb: {
    width: 32,
    height: 32,
    borderRadius: 6,
    marginLeft: -(32 + 4),
    marginRight: spacing.xs,
    backgroundColor: colors.panel2,
  },
  mealItemName: {
    flex: 1,
    color: colors.ink,
    fontFamily: font.body,
    fontSize: 13,
  },
  mealItemMeta: {
    color: colors.dim,
    fontFamily: font.mono,
    fontSize: 12,
  },
  // Planned meal rows — visually distinct from logged rows so users
  // don't confuse "meal plan says you should eat X" with "you ate X".
  plannedRow: {
    borderStyle: "dashed",
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: radius.md,
    marginHorizontal: spacing.sm,
    marginVertical: 4,
    backgroundColor: "transparent",
    gap: spacing.sm,
  },
  plannedBadge: {
    paddingVertical: 2,
    paddingHorizontal: 6,
    borderRadius: 3,
    borderWidth: 1,
    borderColor: colors.dim + "55",
  },
  plannedBadgeText: {
    fontFamily: font.mono,
    fontSize: 8,
    color: colors.dim,
    letterSpacing: 1,
  },
  plannedText: {
    color: colors.dim,
  },
  // Slot drawer (always-expandable meal slots)
  mealDrawer: {
    backgroundColor: colors.panel2,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  mealEmptyRow: {
    paddingHorizontal: spacing.md,
    paddingLeft: spacing.md + 32 + spacing.sm,
    paddingVertical: spacing.sm,
  },
  mealEmptyText: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 13,
    fontStyle: "italic",
  },
  recBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingLeft: spacing.md + 32 + spacing.sm,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  recBtnText: {
    flex: 1,
    color: colors.gold,
    fontFamily: font.bodyBold,
    fontSize: 13,
  },
  // Footer cards
  footerCards: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
  footerCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: spacing.md,
    overflow: "hidden",
  },
  footerRule: {
    width: 3,
    alignSelf: "stretch",
    borderRadius: 2,
    marginRight: spacing.xs,
  },
  footerKicker: {
    color: colors.gold,
    fontFamily: font.mono,
    fontSize: 10,
    letterSpacing: 1.2,
  },
  footerTitle: {
    color: colors.ink,
    fontFamily: font.bodyBold,
    fontSize: 14,
    marginTop: 2,
  },
  // Streak card — dot row + at-risk state
  streakCardAtRisk: {
    borderColor: colors.coral + "66",
  },
  streakDotRow: {
    flexDirection: "row",
    gap: 6,
    marginTop: 8,
  },
  streakDotCol: {
    alignItems: "center",
    gap: 4,
    minWidth: 16,
  },
  streakDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.line,
  },
  streakDotCovered: {
    backgroundColor: colors.gold,
  },
  streakDotToday: {
    backgroundColor: "transparent",
    borderWidth: 1.5,
    borderColor: colors.gold,
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  streakDotFuture: {
    backgroundColor: colors.panel2,
  },
  streakDotLabel: {
    fontFamily: font.mono,
    fontSize: 8,
    color: colors.dim,
    letterSpacing: 0.5,
  },
  streakNext: {
    fontFamily: font.mono,
    fontSize: 10,
    color: colors.gold,
    letterSpacing: 1,
    marginTop: 6,
  },
  sheetFreezeRow: {
    flexDirection: "row",
    gap: 4,
    // Match the visible height of sheetStatValue (fontSize 18) so the
    // snowflake pips baseline-align with the numeric stats to their
    // left — otherwise the icons float above and their label sits
    // higher than "This week" and "Best".
    height: 22,
    alignItems: "center",
  },
  // Streak sheet
  sheetBg: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    justifyContent: "flex-end",
  },
  sheetCard: {
    backgroundColor: colors.panel,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xl,
    alignItems: "center",
    gap: spacing.sm,
  },
  sheetHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.line,
    marginBottom: spacing.md,
  },
  sheetKicker: {
    color: colors.gold,
    fontFamily: font.mono,
    fontSize: 11,
    letterSpacing: 1.5,
  },
  sheetBig: {
    color: colors.gold,
    fontFamily: font.displayBold,
    fontSize: 64,
    lineHeight: 68,
  },
  sheetUnit: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 12,
    marginBottom: spacing.md,
  },
  sheetStatsRow: {
    flexDirection: "row",
    gap: spacing.md,
    marginBottom: spacing.md,
  },
  sheetStat: {
    alignItems: "center",
    gap: 4,
  },
  sheetStatValue: {
    color: colors.ink,
    fontFamily: font.displayBold,
    fontSize: 18,
  },
  sheetStatLabel: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 10,
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  sheetFreezeBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.gold,
  },
  sheetFreezeText: {
    color: colors.bg,
    fontFamily: font.bodyBold,
    fontSize: 13,
  },
  sheetCloseBtn: {
    marginTop: spacing.sm,
    paddingVertical: spacing.xs,
  },
  sheetCloseText: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 13,
  },
  sheetBadgesBtn: {
    marginTop: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.gold + "18",
    borderWidth: 1,
    borderColor: colors.gold + "55",
  },
  sheetBadgesText: {
    color: colors.gold,
    fontFamily: font.bodyBold,
    fontSize: 13,
  },
  // Anniversary modal
  annivBg: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.lg,
  },
  annivCard: {
    alignItems: "center",
    gap: spacing.sm,
    maxWidth: 320,
  },
  annivKicker: {
    color: colors.gold,
    fontFamily: font.mono,
    fontSize: 11,
    letterSpacing: 1.5,
  },
  annivBig: {
    color: colors.gold,
    fontFamily: font.displayBold,
    fontSize: 96,
    lineHeight: 100,
  },
  annivUnit: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 12,
    letterSpacing: 1.2,
  },
  annivRule: {
    width: 40,
    height: 1,
    backgroundColor: colors.line,
    marginVertical: spacing.md,
  },
  annivStatsRow: {
    flexDirection: "row",
    gap: spacing.xl,
    marginBottom: spacing.lg,
  },
  annivStat: {
    alignItems: "center",
    gap: 4,
  },
  annivStatValue: {
    color: colors.ink,
    fontFamily: font.displayBold,
    fontSize: 22,
  },
  annivStatLabel: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 10,
    letterSpacing: 0.5,
  },
  annivCta: {
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.gold,
    marginBottom: spacing.sm,
  },
  annivCtaText: {
    color: colors.bg,
    fontFamily: font.bodyBold,
    fontSize: 14,
  },
  annivShareText: {
    color: colors.dim,
    fontFamily: font.mono,
    fontSize: 11,
    letterSpacing: 1.2,
    textDecorationLine: "underline",
  },
  // Pending scans (Cal.ai "Recently uploaded" pattern)
  pendingWrap: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
  pendingHead: {
    color: colors.ink,
    fontFamily: font.displayBold,
    fontSize: 15,
    marginBottom: spacing.xs,
  },
  pendingCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  pendingThumbWrap: {
    position: "relative",
    width: 52,
    height: 52,
  },
  pendingThumb: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.panel2,
  },
  pendingThumbPh: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.line,
  },
  pendingThumbOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 26,
    backgroundColor: "rgba(0,0,0,0.5)",
    alignItems: "center",
    justifyContent: "center",
  },
  pendingBadge: {
    position: "absolute",
    bottom: -2,
    right: -2,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: colors.panel,
  },
  pendingBadgeReady: {
    backgroundColor: colors.gold,
  },
  pendingBadgeFailed: {
    backgroundColor: colors.coral,
  },
  pendingTitle: {
    color: colors.ink,
    fontFamily: font.bodyBold,
    fontSize: 14,
  },
  pendingRetryPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(220, 90, 70, 0.4)",
    backgroundColor: "rgba(220, 90, 70, 0.08)",
  },
  pendingRetryText: {
    color: colors.coral,
    fontFamily: font.mono,
    fontSize: 11,
    letterSpacing: 0.3,
  },
  pendingBody: {
    color: colors.dim,
    fontFamily: font.body,
    fontSize: 12,
    marginTop: 2,
  },
});
