import { NativeModules, Platform } from "react-native";
import HealthKitPackage, {
  type HealthInputOptions,
  type HealthKitPermissions,
  type HealthPermission,
  type HealthUnit,
  type HealthValue,
  type HealthValueOptions,
} from "react-native-health";

// Call the native module directly, NOT through react-native-health's
// default export. That export is built with
// `Object.assign({}, NativeModules.AppleHealthKit, …)`, which only
// copies own properties. Under the New Architecture a native module's
// methods live on its prototype, so the copy has none of them and every
// HealthKit call fails (App Review rejection, 31 Dec 2026). The package
// is still the source of the permission constants and types.
const AppleHealthKit = NativeModules.AppleHealthKit as
  | typeof HealthKitPackage
  | undefined;

const P =
  HealthKitPackage?.Constants?.Permissions ?? ({} as Record<string, string>);

/**
 * react-native-health returns dates like 2026-12-31T06:23:09.000+0400.
 * Our API only accepts UTC ISO strings, so convert before sending.
 */
function toUtcIso(date: string): string {
  return new Date(
    date.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")
  ).toISOString();
}

const KM_PER_MILE = 1.609344;

const PERMISSIONS: HealthKitPermissions = {
  permissions: {
    read: [
      P.Weight,
      P.BodyFatPercentage,
      P.Workout,
      P.StepCount,
      P.ActiveEnergyBurned,
      P.HeartRate,
      P.DistanceWalkingRunning,
      P.DistanceCycling,
      P.SleepAnalysis,
    ].filter(Boolean) as HealthPermission[],
    write: [P.Weight].filter(Boolean) as HealthPermission[],
  },
};

export interface HealthKitAuthResult {
  ok: boolean;
  // Populated when ok=false so the UI can show WHY the init failed
  // (missing entitlement, unavailable device, user denied, etc).
  error?: string;
}

/**
 * Request HealthKit read/write auth. iOS-only; no-op on Android.
 *
 * HealthKit deliberately doesn't tell us if the user denied a specific
 * permission — a successful `initHealthKit` just means the sheet was
 * shown (or already dismissed). Errors here typically mean:
 *   • Missing entitlement in the .ipa (EAS/Expo config broken)
 *   • Native module didn't link
 *   • Device isn't iOS (simulator, iPad without HealthKit)
 * We surface the raw error string so Settings can display it — much
 * more actionable than a generic "Not granted".
 */
export async function requestHealthKitAuth(): Promise<HealthKitAuthResult> {
  if (Platform.OS !== "ios") {
    return { ok: false, error: "not_ios" };
  }
  // Detect a native module that didn't link and surface an actionable
  // message so we know the fix is the native build, not permissions.
  if (
    !AppleHealthKit ||
    typeof AppleHealthKit.initHealthKit !== "function"
  ) {
    return {
      ok: false,
      error: "native_module_not_linked (rebuild with react-native-health)",
    };
  }
  if (!HealthKitPackage?.Constants?.Permissions) {
    return {
      ok: false,
      error: "healthkit_constants_missing (native side incomplete)",
    };
  }
  return new Promise((resolve) => {
    try {
      AppleHealthKit.initHealthKit(PERMISSIONS, (err) => {
        if (err) {
          const msg =
            typeof err === "string"
              ? err
              : ((err as { message?: string })?.message ?? String(err));
          resolve({ ok: false, error: msg || "init_failed" });
        } else {
          resolve({ ok: true });
        }
      });
    } catch (e) {
      resolve({ ok: false, error: (e as Error).message || "init_threw" });
    }
  });
}

/**
 * Read the most recent weight sample (kg). Returns null if HealthKit has
 * no data or auth was denied.
 */
export function readLatestWeightKg(): Promise<{
  weight_kg: number;
  measured_at: string;
} | null> {
  if (Platform.OS !== "ios" || !AppleHealthKit) return Promise.resolve(null);
  return new Promise((resolve) => {
    const opts: HealthInputOptions = { unit: "gram" as HealthUnit };
    AppleHealthKit.getLatestWeight(opts, (err, res) => {
      if (err || !res) return resolve(null);
      const val = res as unknown as HealthValue & { endDate: string };
      const raw = Number(val.value);
      if (!Number.isFinite(raw) || raw <= 0) return resolve(null);
      const weight_kg = raw > 500 ? raw / 1000 : raw;
      resolve({
        weight_kg: Math.round(weight_kg * 10) / 10,
        measured_at: val.endDate,
      });
    });
  });
}

/**
 * Read the most recent body-fat percentage sample. HealthKit stores as a
 * fraction (0.15 = 15%); we return the percent.
 */
export function readLatestBodyFatPct(): Promise<{
  body_fat_pct: number;
  measured_at: string;
} | null> {
  if (Platform.OS !== "ios" || !AppleHealthKit) return Promise.resolve(null);
  return new Promise((resolve) => {
    AppleHealthKit.getLatestBodyFatPercentage({}, (err, res) => {
      if (err || !res) return resolve(null);
      const val = res as unknown as HealthValue & { endDate: string };
      const raw = Number(val.value);
      if (!Number.isFinite(raw)) return resolve(null);
      const pct = raw < 1 ? raw * 100 : raw;
      resolve({
        body_fat_pct: Math.round(pct * 10) / 10,
        measured_at: val.endDate,
      });
    });
  });
}

/** Read step count for today (local midnight → now).
 *
 * Uses `getDailyStepCountSamples` with `period: 1440` (24h bucket)
 * rather than `getStepCount`, because the latter doesn't dedupe
 * across HealthKit sources (iPhone + Apple Watch) — users would see
 * SE7A numbers that disagreed with the Health app's own total.
 * The daily-sample API wraps HKStatisticsCollectionQuery which
 * dedupes automatically, so this matches Health.app exactly.
 * Also matches the backfill path (`readActivityByDaySince`) so a
 * today-fetch and a past-day backfill never return different totals
 * for the same date. */
export function readTodaySteps(): Promise<number> {
  if (Platform.OS !== "ios" || !AppleHealthKit) return Promise.resolve(0);
  return new Promise((resolve) => {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const opts: HealthInputOptions = {
      startDate: startOfDay.toISOString(),
      endDate: new Date().toISOString(),
      ascending: true,
      includeManuallyAdded: true,
      period: 1440,
    };
    AppleHealthKit.getDailyStepCountSamples(opts, (err, buckets) => {
      if (err || !buckets?.length) return resolve(0);
      // Single 24h bucket covering today — sum values defensively in
      // case HK returns partial buckets at edge-of-day boundaries.
      const total = (buckets as unknown as HealthValue[]).reduce(
        (s, v) => s + (Number(v.value) || 0),
        0
      );
      resolve(Math.round(total));
    });
  });
}

/** Read active energy burned today (kcal), midnight → now. */
export function readTodayActiveEnergy(): Promise<number> {
  if (Platform.OS !== "ios" || !AppleHealthKit) return Promise.resolve(0);
  return new Promise((resolve) => {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const opts: HealthInputOptions = {
      startDate: startOfDay.toISOString(),
      endDate: new Date().toISOString(),
      ascending: true,
      includeManuallyAdded: true,
    };
    // getActiveEnergyBurned returns an array of samples; we sum them up.
    AppleHealthKit.getActiveEnergyBurned(opts, (err, samples) => {
      if (err || !samples) return resolve(0);
      const total = (samples as unknown as HealthValue[]).reduce(
        (s, v) => s + (Number(v.value) || 0),
        0
      );
      resolve(Math.round(total));
    });
  });
}

/**
 * Read step count for a specific local day (YYYY-MM-DD) using the same
 * day-bucket API Health.app itself renders. Lets Home live-match
 * Apple Health on past-day views instead of displaying a stale
 * `daily_activity` snapshot (backfilled infrequently).
 */
export function readDaySteps(dateIso: string): Promise<number> {
  if (Platform.OS !== "ios" || !AppleHealthKit) return Promise.resolve(0);
  return new Promise((resolve) => {
    const [y, m, d] = dateIso.split("-").map(Number);
    if (!y || !m || !d) return resolve(0);
    const start = new Date(y, m - 1, d, 0, 0, 0, 0);
    const end = new Date(y, m - 1, d, 23, 59, 59, 999);
    const opts: HealthInputOptions = {
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      ascending: true,
      includeManuallyAdded: true,
      period: 1440,
    };
    AppleHealthKit.getDailyStepCountSamples(opts, (err, buckets) => {
      if (err || !buckets?.length) return resolve(0);
      const total = (buckets as unknown as HealthValue[]).reduce(
        (s, v) => s + (Number(v.value) || 0),
        0
      );
      resolve(Math.round(total));
    });
  });
}

/** Read active energy burned for a specific local day (YYYY-MM-DD). */
export function readDayActiveEnergy(dateIso: string): Promise<number> {
  if (Platform.OS !== "ios" || !AppleHealthKit) return Promise.resolve(0);
  return new Promise((resolve) => {
    const [y, m, d] = dateIso.split("-").map(Number);
    if (!y || !m || !d) return resolve(0);
    const start = new Date(y, m - 1, d, 0, 0, 0, 0);
    const end = new Date(y, m - 1, d, 23, 59, 59, 999);
    const opts: HealthInputOptions = {
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      ascending: true,
      includeManuallyAdded: true,
    };
    AppleHealthKit.getActiveEnergyBurned(opts, (err, samples) => {
      if (err || !samples) return resolve(0);
      const total = (samples as unknown as HealthValue[]).reduce(
        (s, v) => s + (Number(v.value) || 0),
        0
      );
      resolve(Math.round(total));
    });
  });
}

export interface DailyActivity {
  day: string; // YYYY-MM-DD (local day)
  steps: number;
  active_kcal: number;
}

/**
 * Read per-day steps + active energy from HealthKit for the range
 * `[sinceIso, now]`. Powers the 90-day activity backfill so past-day
 * views on Home show real numbers instead of "—".
 *
 * Steps use HealthKit's native day-bucketed API. Active energy is a
 * flat sample stream (no per-day bucket API in react-native-health),
 * so we sum per local-day here. Both indexed by YYYY-MM-DD.
 */
export function readActivityByDaySince(
  sinceIso: string
): Promise<DailyActivity[]> {
  if (Platform.OS !== "ios" || !AppleHealthKit) return Promise.resolve([]);
  // `period: 1440` = 24h buckets. Without this, getDailyStepCountSamples
  // defaults to hourly buckets, which caused the previous backfill to
  // overwrite each day's total with only the last-hour slice — the
  // reason past-day step counts came out way below what Health shows.
  const opts: HealthInputOptions = {
    startDate: sinceIso,
    endDate: new Date().toISOString(),
    ascending: true,
    includeManuallyAdded: true,
    period: 1440,
  };
  return new Promise((resolve) => {
    // Per-day step counts (HK bucket API). HKStatisticsCollectionQuery
    // under the hood dedupes across sources (iPhone + Apple Watch), so
    // the value already matches what Health.app shows for the day.
    AppleHealthKit.getDailyStepCountSamples(opts, (stepsErr, stepsRows) => {
      const stepsByDay = new Map<string, number>();
      if (!stepsErr && stepsRows) {
        for (const s of stepsRows as unknown as (HealthValue & {
          startDate: string;
        })[]) {
          const day = localDayKey(new Date(s.startDate));
          stepsByDay.set(day, Math.round(Number(s.value) || 0));
        }
      }
      // Active energy: flat samples, sum per local day.
      AppleHealthKit.getActiveEnergyBurned(opts, (kcalErr, kcalRows) => {
        const kcalByDay = new Map<string, number>();
        if (!kcalErr && kcalRows) {
          for (const k of kcalRows as unknown as (HealthValue & {
            startDate: string;
          })[]) {
            const day = localDayKey(new Date(k.startDate));
            kcalByDay.set(day, (kcalByDay.get(day) ?? 0) + Number(k.value || 0));
          }
        }
        const days = new Set<string>([
          ...stepsByDay.keys(),
          ...kcalByDay.keys(),
        ]);
        const out: DailyActivity[] = [];
        for (const day of days) {
          out.push({
            day,
            steps: stepsByDay.get(day) ?? 0,
            active_kcal: Math.round(kcalByDay.get(day) ?? 0),
          });
        }
        out.sort((a, b) => a.day.localeCompare(b.day));
        resolve(out);
      });
    });
  });
}

function localDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export interface WeightSample {
  weight_kg: number;
  body_fat_pct: number | null;
  measured_at: string;
}

/**
 * Read every weight sample HealthKit has since `sinceIso`. Powers the
 * historical backfill in useHealthSync (default 90 days on first
 * connect). Body-fat samples are read separately and matched to the
 * nearest weight sample by time (±10 min) — HealthKit stores them as
 * distinct series, and merging server-side would need a join.
 */
export function readWeightSamplesSince(
  sinceIso: string
): Promise<WeightSample[]> {
  if (Platform.OS !== "ios" || !AppleHealthKit) return Promise.resolve([]);
  const opts: HealthInputOptions = {
    startDate: sinceIso,
    endDate: new Date().toISOString(),
    unit: "gram" as HealthUnit,
    ascending: true,
    limit: 500,
  };
  return new Promise((resolve) => {
    AppleHealthKit.getWeightSamples(opts, (err, weightRows) => {
      if (err || !weightRows) return resolve([]);
      const weights = (weightRows as unknown as (HealthValue & {
        endDate: string;
      })[]).map((w) => {
        const raw = Number(w.value);
        const kg = raw > 500 ? raw / 1000 : raw;
        return {
          weight_kg: Math.round(kg * 10) / 10,
          measured_at: toUtcIso(w.endDate),
        };
      });
      const bfOpts: HealthInputOptions = {
        startDate: sinceIso,
        endDate: new Date().toISOString(),
        ascending: true,
        limit: 500,
      };
      AppleHealthKit.getBodyFatPercentageSamples(bfOpts, (bfErr, bfRows) => {
        const bfSamples = bfErr || !bfRows
          ? []
          : (bfRows as unknown as (HealthValue & { endDate: string })[]).map(
              (b) => {
                const raw = Number(b.value);
                const pct = raw < 1 ? raw * 100 : raw;
                return {
                  pct: Math.round(pct * 10) / 10,
                  ms: new Date(b.endDate).getTime(),
                };
              }
            );
        const matched: WeightSample[] = weights.map((w) => {
          const wMs = new Date(w.measured_at).getTime();
          const nearBf = bfSamples.find(
            (b) => Math.abs(b.ms - wMs) < 10 * 60 * 1000
          );
          return {
            weight_kg: w.weight_kg,
            body_fat_pct: nearBf?.pct ?? null,
            measured_at: w.measured_at,
          };
        });
        resolve(matched);
      });
    });
  });
}

/**
 * Read cardio workouts from HealthKit since the given ISO datetime.
 * Maps Apple's `activityName` (e.g. "Running", "Cycling") into SE7A's
 * kind enum (run/ride/etc). Samples we can't map fall to "other".
 */
export interface HkWorkout {
  hk_uuid: string;
  kind:
    | "run"
    | "walk"
    | "ride"
    | "swim"
    | "row"
    | "elliptical"
    | "hike"
    | "other";
  started_at: string;
  duration_min: number;
  distance_km: number | null;
  kcal_burned: number | null;
  avg_hr: number | null;
}

export function readWorkoutsSince(sinceIso: string): Promise<HkWorkout[]> {
  if (Platform.OS !== "ios" || !AppleHealthKit) return Promise.resolve([]);
  return new Promise((resolve) => {
    const opts: HealthInputOptions = {
      startDate: sinceIso,
      endDate: new Date().toISOString(),
      ascending: true,
    };
    AppleHealthKit.getSamples(
      { ...opts, type: "Workout" } as HealthInputOptions,
      (err, samples) => {
        if (err || !samples) return resolve([]);
        const list = samples as unknown as {
          id: string;
          activityName?: string;
          activityId?: number;
          calories?: number;
          distance?: number; // miles
          start: string;
          end: string;
          metadata?: { HKAverageHeartRate?: number };
        }[];
        const mapped: HkWorkout[] = list.map((w) => ({
          hk_uuid: w.id,
          kind: mapActivityKind(w.activityName ?? ""),
          started_at: toUtcIso(w.start),
          duration_min: Math.round(
            (new Date(toUtcIso(w.end)).getTime() -
              new Date(toUtcIso(w.start)).getTime()) /
              60_000
          ),
          distance_km:
            typeof w.distance === "number" && w.distance > 0
              ? Math.round(w.distance * KM_PER_MILE * 100) / 100
              : null,
          kcal_burned:
            typeof w.calories === "number"
              ? Math.round(w.calories)
              : null,
          avg_hr:
            typeof w.metadata?.HKAverageHeartRate === "number"
              ? Math.round(w.metadata.HKAverageHeartRate)
              : null,
        }));
        // The API rejects zero-length sessions (under 30 seconds).
        resolve(mapped.filter((w) => w.duration_min > 0));
      }
    );
  });
}

function mapActivityKind(name: string): HkWorkout["kind"] {
  const n = name.toLowerCase();
  if (n.includes("run")) return "run";
  if (n.includes("walk")) return "walk";
  if (n.includes("hike")) return "hike";
  if (n.includes("cycl") || n.includes("bike") || n.includes("ride"))
    return "ride";
  if (n.includes("swim")) return "swim";
  if (n.includes("row")) return "row";
  if (n.includes("elliptical")) return "elliptical";
  return "other";
}

export interface HkSleep {
  hk_uuid: string; // synthesized session ID (see buildSession)
  night_date: string; // YYYY-MM-DD, anchored to wake date
  start_at: string;
  end_at: string;
  duration_minutes: number;
  time_in_bed_minutes: number;
  deep_minutes: number | null;
  rem_minutes: number | null;
  light_minutes: number | null;
  awake_minutes: number | null;
}

interface HkSleepSample {
  id?: string;
  startDate: string;
  endDate: string;
  sourceId?: string;
  sourceName?: string;
  value: string; // "INBED" | "ASLEEP" | "CORE" | "DEEP" | "REM" | "AWAKE" | "UNSPECIFIED"
}

const MIN_MAIN_SLEEP_MINUTES = 30; // filter naps; main-sleep only

/**
 * Read sleep sessions since the given ISO datetime and roll HealthKit's
 * flat sample stream (InBed / stage / Awake, one row per stretch) into
 * one session per night per source.
 *
 * Grouping rules — HealthKit doesn't have a native "session" concept:
 *   - Bucket samples by sourceId first (an Apple Watch and a Whoop
 *     mirror both write to HK; keep them separate rather than mashing
 *     their overlapping samples into one artificially long night)
 *   - Within a source, start a new session when the gap between the
 *     previous session's max endDate and the next sample's startDate
 *     exceeds 60 min. Anything shorter is treated as the same session
 *   - Filter sessions < 30 min (naps, accidental InBed logs)
 *
 * Session dedupe ID is deterministic (`sourceId:startTimestamp`) so
 * repeat syncs upsert cleanly on (user, source, provider_session_id).
 */
export function readSleepSessionsSince(sinceIso: string): Promise<HkSleep[]> {
  if (Platform.OS !== "ios" || !AppleHealthKit) return Promise.resolve([]);
  return new Promise((resolve) => {
    const opts: HealthInputOptions = {
      startDate: sinceIso,
      endDate: new Date().toISOString(),
      ascending: true,
    };
    AppleHealthKit.getSleepSamples(opts, (err, samples) => {
      if (err || !samples) return resolve([]);
      resolve(groupSleepSessions(samples as unknown as HkSleepSample[]));
    });
  });
}

function groupSleepSessions(samples: HkSleepSample[]): HkSleep[] {
  const bySource = new Map<string, HkSleepSample[]>();
  for (const s of samples) {
    const key = s.sourceId ?? "unknown";
    const list = bySource.get(key) ?? [];
    list.push(s);
    bySource.set(key, list);
  }

  const gapMs = 60 * 60 * 1000;
  const out: HkSleep[] = [];
  for (const [sourceId, list] of bySource) {
    list.sort(
      (a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime()
    );
    let bucket: HkSleepSample[] = [];
    const flush = () => {
      if (bucket.length === 0) return;
      const session = buildSleepSession(sourceId, bucket);
      if (session) out.push(session);
      bucket = [];
    };
    for (const s of list) {
      if (bucket.length === 0) {
        bucket.push(s);
        continue;
      }
      const lastEnd = Math.max(
        ...bucket.map((b) => new Date(b.endDate).getTime())
      );
      const startMs = new Date(s.startDate).getTime();
      if (startMs - lastEnd > gapMs) {
        flush();
        bucket.push(s);
      } else {
        bucket.push(s);
      }
    }
    flush();
  }
  return out;
}

function buildSleepSession(
  sourceId: string,
  samples: HkSleepSample[]
): HkSleep | null {
  const startMs = Math.min(
    ...samples.map((s) => new Date(s.startDate).getTime())
  );
  const endMs = Math.max(...samples.map((s) => new Date(s.endDate).getTime()));
  const spanMs = endMs - startMs;
  if (spanMs <= 0) return null;

  let deepMs = 0;
  let remMs = 0;
  let coreMs = 0;
  let awakeMs = 0;
  let asleepMs = 0; // legacy ASLEEP / UNSPECIFIED
  let inBedMs = 0;

  for (const s of samples) {
    const sms =
      new Date(s.endDate).getTime() - new Date(s.startDate).getTime();
    if (sms <= 0) continue;
    switch (s.value) {
      case "DEEP":
        deepMs += sms;
        break;
      case "REM":
        remMs += sms;
        break;
      case "CORE":
        coreMs += sms;
        break;
      case "AWAKE":
        awakeMs += sms;
        break;
      case "ASLEEP":
      case "UNSPECIFIED":
        asleepMs += sms;
        break;
      case "INBED":
        inBedMs += sms;
        break;
    }
  }

  const stageTotal = deepMs + remMs + coreMs;
  const hasStages = stageTotal > 0;
  // Prefer summed stage minutes when we have them (iOS 16+ Apple Watch),
  // otherwise fall back to the legacy ASLEEP samples, and only if
  // neither exists infer duration from InBed minus Awake.
  const asleepChosenMs = hasStages
    ? stageTotal
    : asleepMs > 0
      ? asleepMs
      : Math.max(0, (inBedMs > 0 ? inBedMs : spanMs) - awakeMs);
  const durationMinutes = Math.round(asleepChosenMs / 60_000);
  if (durationMinutes < MIN_MAIN_SLEEP_MINUTES) return null;

  const wake = new Date(endMs);
  const nightDate = `${wake.getFullYear()}-${String(wake.getMonth() + 1).padStart(2, "0")}-${String(wake.getDate()).padStart(2, "0")}`;

  return {
    hk_uuid: `${sourceId}:${startMs}`,
    night_date: nightDate,
    start_at: new Date(startMs).toISOString(),
    end_at: new Date(endMs).toISOString(),
    duration_minutes: durationMinutes,
    time_in_bed_minutes: Math.round(
      (inBedMs > 0 ? inBedMs : spanMs) / 60_000
    ),
    deep_minutes: hasStages ? Math.round(deepMs / 60_000) : null,
    rem_minutes: hasStages ? Math.round(remMs / 60_000) : null,
    light_minutes: hasStages ? Math.round(coreMs / 60_000) : null,
    awake_minutes: awakeMs > 0 ? Math.round(awakeMs / 60_000) : null,
  };
}

/**
 * Write a weight the user logged in SE7A back to Apple Health. No-op if
 * they haven't allowed it.
 *
 * `measuredAt` must be from BEFORE the weight is posted to the server:
 * syncWeightAndBf skips samples older than the newest server row, which
 * is what stops this sample being re-imported as a second weigh-in.
 */
export function writeWeightKg(
  weight_kg: number,
  measuredAt: Date
): Promise<void> {
  if (Platform.OS !== "ios" || !AppleHealthKit) return Promise.resolve();
  return new Promise((resolve) => {
    const opts: HealthValueOptions = {
      value: weight_kg * 1000,
      unit: "gram" as HealthUnit,
      startDate: measuredAt.toISOString(),
    };
    AppleHealthKit.saveWeight(opts, () => resolve());
  });
}
