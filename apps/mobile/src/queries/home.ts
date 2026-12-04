import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

// Shared response types for Home's secondary endpoints. These were
// inline in app/(tabs)/index.tsx; moved here so the query hooks and
// the component import from the same place.

export interface WaterTodayResponse {
  total_ml: number;
  target_ml: number;
  entries: number;
}

export interface DayStatusResponse {
  kind: "lift" | "rest" | "none";
  base_target: number | null;
  delta_applied: number;
  adjusted_target: number | null;
}

export interface FastingActiveResponse {
  active: { id: number; started_at: string; target_hours: number } | null;
}

export interface StreakResponse {
  current_days: number;
  longest_days: number;
  days_this_week: number;
  todays_status: "logged" | "not_yet";
  freezes_available_this_month: number;
  freezes_monthly_budget: number;
  freezable_days: string[];
  week_days?: {
    day_key: string;
    covered: boolean;
    is_today: boolean;
    is_future: boolean;
  }[];
}

export interface SleepTodayResponse {
  last_night: {
    night_date: string;
    duration_minutes: number;
    sleep_score: number | null;
    hrv_ms: number | null;
    resting_hr_bpm: number | null;
    source: string;
  } | null;
  seven_day: {
    nights_logged: number;
    avg_duration_minutes: number | null;
  };
  recovery: {
    day: string;
    score: number;
    band: "poor" | "compromised" | "primed" | null;
    source: string;
  } | null;
}

export interface CardioTodayResponse {
  sessions: {
    id: number;
    kind: string;
    duration_min: number;
    distance_km: number | null;
    kcal_burned: number | null;
  }[];
  totals: {
    duration_min: number;
    distance_km: number;
    kcal_burned: number;
  };
  activity: {
    steps: number | null;
    active_kcal: number | null;
  };
}

export interface ReportMetaResponse {
  report: {
    week_index: number;
    total_weeks: number;
    checkpoints_met?: number[];
  } | null;
}

// Query key hierarchy. Keep flat and documented so invalidation
// (`queryClient.invalidateQueries({ queryKey: ["home", "water"] })`)
// after mutations is obvious at call sites.
export const homeKeys = {
  water: () => ["home", "water"] as const,
  dayStatus: () => ["home", "day-status"] as const,
  fasting: () => ["home", "fasting"] as const,
  streak: (tzOffsetMin: number) => ["home", "streak", tzOffsetMin] as const,
  cardio: (dateIso: string | null) => ["home", "cardio", dateIso] as const,
  sleep: () => ["home", "sleep"] as const,
  reportMeta: () => ["home", "report-meta"] as const,
};

// Secondary Home fetches. The ledger + profile stay on manual load()
// for now because they have complex optimistic-merge logic that
// doesn't translate cleanly to pure useQuery. These seven do.

export function useWaterToday(enabled = true) {
  return useQuery({
    queryKey: homeKeys.water(),
    queryFn: () => api<WaterTodayResponse>("/api/water/today"),
    enabled,
  });
}

export function useDayStatus(enabled = true) {
  return useQuery({
    queryKey: homeKeys.dayStatus(),
    queryFn: () => api<DayStatusResponse>("/api/day/status"),
    enabled,
  });
}

export function useFastingCurrent(enabled = true) {
  return useQuery({
    queryKey: homeKeys.fasting(),
    queryFn: () => api<FastingActiveResponse>("/api/fasting/current"),
    enabled,
  });
}

export function useStreak(tzOffsetMin: number, enabled = true) {
  return useQuery({
    queryKey: homeKeys.streak(tzOffsetMin),
    queryFn: () =>
      api<StreakResponse>(`/api/streaks?tz_offset_min=${tzOffsetMin}`),
    enabled,
  });
}

export function useCardioToday(
  dateIso: string | null,
  isToday: boolean,
  enabled = true
) {
  return useQuery({
    queryKey: homeKeys.cardio(isToday ? null : dateIso),
    queryFn: () =>
      api<CardioTodayResponse>(
        isToday ? "/api/cardio/today" : `/api/cardio/today?day=${dateIso}`
      ),
    enabled,
  });
}

export function useSleepToday(enabled = true) {
  return useQuery({
    queryKey: homeKeys.sleep(),
    queryFn: () => api<SleepTodayResponse>("/api/sleep/today"),
    enabled,
  });
}

export function useReportMeta(enabled = true) {
  return useQuery({
    queryKey: homeKeys.reportMeta(),
    queryFn: () => api<ReportMetaResponse>("/api/reports/current"),
    enabled,
  });
}
