import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Sentry from "@sentry/react-native";
import * as HK from "./healthkit";
import * as HC from "./healthConnect";
import { api } from "./api";
import { markDayDirty } from "./calendarCache";
import { supabase } from "./supabase";

// Read by the Connections screen to show Apple Health / Health Connect
// as connected.
export const HEALTH_CONNECTED_KEY = "se7a_health_connected";
const LAST_SYNC_KEY = "se7a_hk_last_sync";
const LAST_WORKOUT_SYNC_KEY = "se7a_hk_last_workout_sync";
const LAST_SLEEP_SYNC_KEY = "se7a_hc_last_sleep_sync";
const WEIGHT_HISTORY_DONE_KEY = "se7a_hk_weight_history_done";
// _v2 bump: v1 ran the HK daily-step read without period:1440, so the
// backfill stored just the final hour of each past day. Bumping the
// key re-runs the backfill with the correct code; the server upsert
// overwrites the wrong rows cleanly.
const ACTIVITY_HISTORY_DONE_KEY = "se7a_hk_activity_history_done_v2";
// /api/sleep/import accepts at most 50 sessions per request.
const SLEEP_BATCH_SIZE = 50;
const RECENT_WINDOW_MS = 6 * 60 * 60 * 1000; // 6 hours
const BACKFILL_MS = 90 * 86_400_000; // 90 days on first connect

/**
 * On mount: request platform-appropriate health auth (HealthKit on iOS,
 * Health Connect on Android), then run the sync paths in parallel —
 * each guarded by its own throttle so they don't hammer the store on
 * every tab focus:
 *
 *   1. Latest weight + body-fat → weight_logs (6h window)
 *   2. Today's steps + active kcal → daily_activity
 *   3. New cardio workouts since last sync → cardio_sessions
 *   4. New sleep sessions since last sync → sleep_sessions
 *      (Android only for now; HealthKit sleep import is a follow-up)
 *
 * All paths degrade silently on failure — auth denied, no data,
 * network error — none of them should ever surface to the user.
 * Calendar invalidation fires after any successful write so the day
 * dots re-fetch on next focus.
 */
export function useHealthSync(userId: string | undefined) {
  const ranThisSession = useRef(false);

  useEffect(() => {
    if (!userId || ranThisSession.current) return;

    (async () => {
      if (Platform.OS === "ios") {
        // requestHealthKitAuth returns { ok, error? } (build 65
        // diagnostic refactor). The old code did `if (!authed)`
        // against an object which was always truthy, so we silently
        // ran the sync paths even when auth failed. Real check now.
        const res = await HK.requestHealthKitAuth();
        if (!res.ok) {
          // Do NOT mark the session ran — if auth failed here (e.g.
          // Home mounted before the user tapped Enable in Settings)
          // we want the next Home focus in the same session to retry
          // once permission is granted. Otherwise the user would
          // have to force-quit the app to see data flow.
          console.warn("[healthkit] auth failed", res.error);
          // Capture the detail string so we can tell native-link
          // issues (native_module_not_linked, healthkit_constants_
          // missing) apart from user-denied / undetermined states.
          // Alertable in Sentry — these are regressions, not
          // normal states.
          Sentry.captureMessage("healthkit auth failed", {
            level: "warning",
            tags: {
              surface: "home_mount",
              hk_error: res.error ?? "unknown",
            },
          });
          return;
        }
        ranThisSession.current = true;
        await AsyncStorage.setItem(HEALTH_CONNECTED_KEY, "1").catch(() => {});
        await Promise.all([
          syncWeightAndBf(userId, "healthkit"),
          syncWeightHistoryOnce(userId, "healthkit"),
          syncTodayActivity("healthkit"),
          syncActivityHistoryOnce(userId, "healthkit"),
          syncRecentWorkouts("healthkit"),
          syncRecentSleep("healthkit"),
        ]);
      } else if (Platform.OS === "android") {
        const authed = await HC.requestHealthConnectAuth();
        if (!authed) return;
        ranThisSession.current = true;
        await Promise.all([
          syncWeightAndBf(userId, "health_connect"),
          syncWeightHistoryOnce(userId, "health_connect"),
          syncTodayActivity("health_connect"),
          syncActivityHistoryOnce(userId, "health_connect"),
          syncRecentWorkouts("health_connect"),
          syncRecentSleep("health_connect"),
        ]);
      }
    })();
  }, [userId]);
}

type Source = "healthkit" | "health_connect";

/**
 * Fast sync for just today's steps + active energy. Called from
 * Home's pull-to-refresh BEFORE the spinner drops so today's step
 * count matches the Health app immediately. One HK aggregate read
 * (~200ms) + one upsert. Heavier syncs (history, workouts, sleep,
 * external integrations) continue to run in the background.
 */
export async function syncTodayHealthNow(_userId: string): Promise<void> {
  const source: Source = Platform.OS === "ios" ? "healthkit" : "health_connect";
  if (Platform.OS !== "ios" && Platform.OS !== "android") return;
  try {
    await syncTodayActivity(source);
  } catch {
    /* silent */
  }
}

/**
 * Trigger all sync paths for the current platform. Called from
 * Settings' Enable button after auth succeeds AND from Home's
 * pull-to-refresh so a manual refresh actually re-pulls health data
 * (rather than relying on the once-per-session ref).
 *
 * `force` drops the local throttles (weight 6h window, workout/sleep
 * "since last sync" cursors) so a manual refresh actually reaches
 * back to today's data. Server-side dedup keeps this idempotent.
 * Reports per category what was updated, had no data, or failed to
 * upload, so manual triggers can tell the user the truth.
 */
export type HealthSyncCategory = "weight" | "activity" | "workouts" | "sleep";

type SyncOutcome = "synced" | "empty" | "failed";

export type HealthSyncResult =
  | ({ ok: true } & Record<SyncOutcome, HealthSyncCategory[]>)
  | { ok: false; reason: "unsupported_platform" | "auth_failed"; detail?: string };

export async function syncHealthNow(
  userId: string,
  opts: { force?: boolean; resyncHistory?: boolean } = {}
): Promise<HealthSyncResult> {
  const source: Source = Platform.OS === "ios" ? "healthkit" : "health_connect";
  if (Platform.OS !== "ios" && Platform.OS !== "android") {
    return { ok: false, reason: "unsupported_platform" };
  }

  // Re-check platform auth on every manual trigger. Users may have
  // revoked a category since the auto-sync at Home mount, and the
  // auto-sync marks ranThisSession.current=true which blocks further
  // attempts for the session — so without this check the button
  // would silently do nothing.
  if (Platform.OS === "ios") {
    const authRes = await HK.requestHealthKitAuth();
    if (!authRes.ok) {
      return { ok: false, reason: "auth_failed", detail: authRes.error };
    }
  } else if (Platform.OS === "android") {
    const authed = await HC.requestHealthConnectAuth();
    if (!authed) {
      return { ok: false, reason: "auth_failed" };
    }
  }

  try {
    if (opts.force) {
      // Drop the throttles so this refresh actually re-reads.
      await Promise.all([
        AsyncStorage.removeItem(LAST_SYNC_KEY),
        AsyncStorage.removeItem(LAST_WORKOUT_SYNC_KEY),
        AsyncStorage.removeItem(LAST_SLEEP_SYNC_KEY),
      ]);
    }
    if (opts.resyncHistory) {
      // Also drop the one-shot history-backfill flags so the 90-day
      // activity + weight backfills re-run. Covers the common case
      // where the user granted Steps / Weight permission AFTER the
      // first sync attempt (which returned 0 and marked DONE anyway
      // in old builds) — their past days were stuck empty until this
      // button was added.
      await Promise.all([
        AsyncStorage.removeItem(ACTIVITY_HISTORY_DONE_KEY),
        AsyncStorage.removeItem(WEIGHT_HISTORY_DONE_KEY),
      ]);
    }
    const [weight, weightHistory, today, activityHistory, workouts, sleep] =
      await Promise.all([
        syncWeightAndBf(userId, source),
        syncWeightHistoryOnce(userId, source),
        syncTodayActivity(source),
        syncActivityHistoryOnce(userId, source),
        syncRecentWorkouts(source),
        syncRecentSleep(source),
      ]);
    const outcomes: Record<HealthSyncCategory, SyncOutcome> = {
      weight: combineOutcomes(weight, weightHistory),
      activity: combineOutcomes(today, activityHistory),
      workouts,
      sleep,
    };
    const withOutcome = (o: SyncOutcome) =>
      (Object.keys(outcomes) as HealthSyncCategory[]).filter(
        (c) => outcomes[c] === o
      );
    return {
      ok: true,
      synced: withOutcome("synced"),
      empty: withOutcome("empty"),
      failed: withOutcome("failed"),
    };
  } catch {
    // Individual sync paths already swallow their own errors, so this
    // is something exceptional (e.g. local storage).
    return {
      ok: true,
      synced: [],
      empty: [],
      failed: ["weight", "activity", "workouts", "sleep"],
    };
  }
}

function combineOutcomes(a: SyncOutcome, b: SyncOutcome): SyncOutcome {
  if (a === "failed" || b === "failed") return "failed";
  return a === "synced" || b === "synced" ? "synced" : "empty";
}

/**
 * One-shot 90-day historical weight backfill. Runs on first successful
 * connect (per platform, per install) so the trend chart has data
 * beyond just the samples logged since install. Server dedups by
 * ±1h so re-runs after a bug/reinstall don't duplicate.
 */
async function syncWeightHistoryOnce(
  _userId: string,
  source: Source
): Promise<SyncOutcome> {
  try {
    const done = await AsyncStorage.getItem(WEIGHT_HISTORY_DONE_KEY);
    if (done === "1") return "synced";

    const sinceIso = new Date(Date.now() - BACKFILL_MS).toISOString();
    const samples =
      source === "healthkit"
        ? await HK.readWeightSamplesSince(sinceIso)
        : await HC.readWeightSamplesSince(sinceIso);

    if (samples.length === 0) {
      // 0 samples might mean "no weight data in HK" OR "weight
      // permission wasn't granted this session". Leave DONE_KEY
      // unset so the next session re-checks after the user grants
      // more categories in iOS Settings. Cheap: just an empty read.
      return "empty";
    }

    await api("/api/weight/bulk-import", {
      method: "POST",
      body: JSON.stringify({ samples }),
    });
    markDayDirty();
    await AsyncStorage.setItem(WEIGHT_HISTORY_DONE_KEY, "1");
    return "synced";
  } catch {
    /* silent — WEIGHT_HISTORY_DONE_KEY stays unset so next boot retries */
    return "failed";
  }
}

/**
 * One-shot 90-day activity history backfill. Reads per-day steps +
 * active energy from the health store and bulk-upserts daily_activity
 * so past-day Home views (swipe to yesterday, last week, etc.) show
 * the right numbers instead of dashes. Same 0-samples-retry policy
 * as the weight history backfill.
 */
async function syncActivityHistoryOnce(
  _userId: string,
  source: Source
): Promise<SyncOutcome> {
  try {
    const done = await AsyncStorage.getItem(ACTIVITY_HISTORY_DONE_KEY);
    if (done === "1") return "synced";

    const sinceIso = new Date(Date.now() - BACKFILL_MS).toISOString();
    const days =
      source === "healthkit"
        ? await HK.readActivityByDaySince(sinceIso)
        : await HC.readActivityByDaySince(sinceIso);

    if (days.length === 0) {
      // Retry next session if we got nothing — likely the user
      // hasn't granted the Steps or Active Energy categories yet.
      return "empty";
    }

    await api("/api/activity/bulk-import", {
      method: "POST",
      body: JSON.stringify({ days }),
    });
    markDayDirty();
    await AsyncStorage.setItem(ACTIVITY_HISTORY_DONE_KEY, "1");
    return "synced";
  } catch {
    /* silent — key stays unset so next boot retries */
    return "failed";
  }
}

async function syncWeightAndBf(
  userId: string,
  source: Source
): Promise<SyncOutcome> {
  try {
    const lastSync = await AsyncStorage.getItem(LAST_SYNC_KEY);
    if (lastSync && Date.now() - Number(lastSync) < RECENT_WINDOW_MS) {
      return "synced";
    }

    const [weight, bf] = await Promise.all([
      source === "healthkit" ? HK.readLatestWeightKg() : HC.readLatestWeightKg(),
      source === "healthkit"
        ? HK.readLatestBodyFatPct()
        : HC.readLatestBodyFatPct(),
    ]);
    if (!weight) return "empty";

    const { data: latest } = await supabase
      .from("weight_logs")
      .select("weight_kg, logged_at")
      .eq("user_id", userId)
      .order("logged_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (
      latest?.logged_at &&
      new Date(latest.logged_at).getTime() >=
        new Date(weight.measured_at).getTime()
    ) {
      await AsyncStorage.setItem(LAST_SYNC_KEY, String(Date.now()));
      return "synced";
    }

    if (
      latest?.weight_kg != null &&
      Math.abs(Number(latest.weight_kg) - weight.weight_kg) < 0.05 &&
      latest.logged_at &&
      Date.now() - new Date(latest.logged_at).getTime() < 60 * 60 * 1000
    ) {
      await AsyncStorage.setItem(LAST_SYNC_KEY, String(Date.now()));
      return "synced";
    }

    await api("/api/weight", {
      method: "POST",
      body: JSON.stringify({
        weight_kg: weight.weight_kg,
        body_fat_pct: bf?.body_fat_pct,
      }),
    });
    markDayDirty();
    await AsyncStorage.setItem(LAST_SYNC_KEY, String(Date.now()));
    return "synced";
  } catch {
    /* silent */
    return "failed";
  }
}

async function syncTodayActivity(source: Source): Promise<SyncOutcome> {
  try {
    const [steps, activeKcal] = await Promise.all([
      source === "healthkit" ? HK.readTodaySteps() : HC.readTodaySteps(),
      source === "healthkit"
        ? HK.readTodayActiveEnergy()
        : HC.readTodayActiveEnergy(),
    ]);
    if (steps === 0 && activeKcal === 0) return "empty";
    const now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    await api("/api/activity/import", {
      method: "POST",
      body: JSON.stringify({ day, steps, active_kcal: activeKcal }),
    });
    markDayDirty();
    return "synced";
  } catch {
    /* silent */
    return "failed";
  }
}

async function syncRecentWorkouts(source: Source): Promise<SyncOutcome> {
  let failed = false;
  try {
    const lastRaw = await AsyncStorage.getItem(LAST_WORKOUT_SYNC_KEY);
    const sinceIso = lastRaw
      ? new Date(Number(lastRaw)).toISOString()
      : new Date(Date.now() - BACKFILL_MS).toISOString();

    if (source === "healthkit") {
      const workouts = await HK.readWorkoutsSince(sinceIso);
      if (workouts.length === 0) {
        await AsyncStorage.setItem(LAST_WORKOUT_SYNC_KEY, String(Date.now()));
        return "empty";
      }
      for (const w of workouts) {
        await api("/api/cardio", {
          method: "POST",
          body: JSON.stringify({
            kind: w.kind,
            started_at: w.started_at,
            duration_min: w.duration_min,
            distance_km: w.distance_km,
            kcal_burned: w.kcal_burned,
            avg_hr: w.avg_hr,
            source: "healthkit",
            hk_uuid: w.hk_uuid,
          }),
        }).catch(() => {
          // Keep going; other imports still run.
          failed = true;
        });
      }
    } else {
      const workouts = await HC.readWorkoutsSince(sinceIso);
      if (workouts.length === 0) {
        await AsyncStorage.setItem(LAST_WORKOUT_SYNC_KEY, String(Date.now()));
        return "empty";
      }
      for (const w of workouts) {
        await api("/api/cardio", {
          method: "POST",
          body: JSON.stringify({
            kind: w.kind,
            started_at: w.started_at,
            duration_min: w.duration_min,
            distance_km: w.distance_km,
            kcal_burned: w.kcal_burned,
            avg_hr: w.avg_hr,
            source: "health_connect",
            hc_uuid: w.hc_uuid,
          }),
        }).catch(() => {
          // Keep going; other imports still run.
          failed = true;
        });
      }
    }
    markDayDirty();
    await AsyncStorage.setItem(LAST_WORKOUT_SYNC_KEY, String(Date.now()));
    return failed ? "failed" : "synced";
  } catch {
    /* silent */
    return "failed";
  }
}

/**
 * Read sleep from whichever store the platform exposes and batch-POST
 * to /api/sleep/import. HealthKit + Health Connect return equivalent
 * shapes (only the UUID field name differs); the mapper here
 * normalizes both into the sleep_sessions row shape.
 */
async function syncRecentSleep(source: Source): Promise<SyncOutcome> {
  let failed = false;
  try {
    const lastRaw = await AsyncStorage.getItem(LAST_SLEEP_SYNC_KEY);
    const sinceIso = lastRaw
      ? new Date(Number(lastRaw)).toISOString()
      : new Date(Date.now() - BACKFILL_MS).toISOString();

    const sessions =
      source === "healthkit"
        ? (await HK.readSleepSessionsSince(sinceIso)).map((s) => ({
            provider_session_id: s.hk_uuid,
            night_date: s.night_date,
            start_at: s.start_at,
            end_at: s.end_at,
            duration_minutes: s.duration_minutes,
            time_in_bed_minutes: s.time_in_bed_minutes,
            deep_minutes: s.deep_minutes,
            rem_minutes: s.rem_minutes,
            light_minutes: s.light_minutes,
            awake_minutes: s.awake_minutes,
          }))
        : (await HC.readSleepSessionsSince(sinceIso)).map((s) => ({
            provider_session_id: s.hc_uuid,
            night_date: s.night_date,
            start_at: s.start_at,
            end_at: s.end_at,
            duration_minutes: s.duration_minutes,
            time_in_bed_minutes: s.time_in_bed_minutes,
            deep_minutes: s.deep_minutes,
            rem_minutes: s.rem_minutes,
            light_minutes: s.light_minutes,
            awake_minutes: s.awake_minutes,
          }));

    if (sessions.length === 0) {
      await AsyncStorage.setItem(LAST_SLEEP_SYNC_KEY, String(Date.now()));
      return "empty";
    }
    for (let i = 0; i < sessions.length; i += SLEEP_BATCH_SIZE) {
      await api("/api/sleep/import", {
        method: "POST",
        body: JSON.stringify({
          source,
          sessions: sessions.slice(i, i + SLEEP_BATCH_SIZE),
        }),
      }).catch(() => {
        failed = true;
      });
    }
    markDayDirty();
    await AsyncStorage.setItem(LAST_SLEEP_SYNC_KEY, String(Date.now()));
    return failed ? "failed" : "synced";
  } catch {
    /* silent */
    return "failed";
  }
}
