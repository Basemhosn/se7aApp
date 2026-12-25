import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Sunday morning cron. Fires once a week; loops over every registered
 * push token, composes a personalized recap for the owning user, and
 * pushes it via Expo Push API.
 *
 * Auth: Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` when
 * CRON_SECRET is set on the project. We reject anything else so the
 * endpoint can't be spammed publicly.
 *
 * Env required (both must be set for this to do real work):
 * - CRON_SECRET — any random string, matches vercel.json cron header
 * - SUPABASE_SERVICE_ROLE_KEY — from Supabase dashboard → Settings → API
 *   (needed because the cron reads across all users, not just the caller)
 */
export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    return await runWeeklyRecap();
  } catch (e) {
    // Explicit capture — this cron fires once a WEEK, so a silent 500
    // means a seven-day blackout before anyone notices. Pair with the
    // Sentry alert rule tagged route:cron/notifications-weekly-recap.
    Sentry.captureException(e, {
      tags: { route: "cron/notifications-weekly-recap" },
      level: "error",
    });
    return NextResponse.json(
      { error: "cron_failed", details: String((e as Error)?.message ?? e) },
      { status: 500 }
    );
  }
}

async function runWeeklyRecap(): Promise<NextResponse> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    return NextResponse.json(
      { error: "missing_env", details: "SUPABASE_SERVICE_ROLE_KEY not set" },
      { status: 503 }
    );
  }

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: tokens, error: tokErr } = await admin
    .from("push_tokens")
    .select("user_id, expo_token, platform");
  if (tokErr) {
    return NextResponse.json(
      { error: "load_failed", details: tokErr.message },
      { status: 500 }
    );
  }

  // Respect the per-user weekly_recap toggle.
  const tokenUserIds = [...new Set((tokens ?? []).map((t) => t.user_id))];
  const { data: prefsRows } = await admin
    .from("profiles")
    .select("user_id, notification_prefs")
    .in("user_id", tokenUserIds);
  const optedOut = new Set<string>();
  for (const p of (prefsRows ?? []) as {
    user_id: string;
    notification_prefs: { weekly_recap?: boolean } | null;
  }[]) {
    if (p.notification_prefs?.weekly_recap === false) optedOut.add(p.user_id);
  }

  const weekAgo = new Date();
  weekAgo.setHours(0, 0, 0, 0);
  weekAgo.setDate(weekAgo.getDate() - 7);
  const weekAgoIso = weekAgo.toISOString();

  const messages: {
    to: string;
    title: string;
    body: string;
    sound: "default";
  }[] = [];

  const userIds = tokenUserIds.filter((id) => !optedOut.has(id));

  // Batch-load each table once across ALL opted-in users and group
  // by user_id in memory. The previous per-user loop issued 5 queries
  // per user; at thousands of users that exceeded the 60s maxDuration
  // and silently dropped the weekly recap for later users.
  const [mealsRes, weightsRes, workoutsRes, priorWorkoutsRes] =
    await Promise.all([
      admin
        .from("meal_items")
        .select("user_id, eaten_at")
        .in("user_id", userIds)
        .gte("eaten_at", weekAgoIso),
      admin
        .from("weight_logs")
        .select("user_id, weight_kg, logged_at")
        .in("user_id", userIds)
        .gte("logged_at", weekAgoIso)
        .order("logged_at", { ascending: true }),
      admin
        .from("workout_sessions")
        .select("user_id, completed_at, exercises")
        .in("user_id", userIds)
        .gte("completed_at", weekAgoIso),
      // Prior-week workouts for the PR calculation. Fetch a bounded
      // window per user via an outer limit; power users with
      // thousands of sessions may falsely flag a PR, which is
      // acceptable for a Sunday recap message.
      admin
        .from("workout_sessions")
        .select("user_id, completed_at, exercises")
        .in("user_id", userIds)
        .lt("completed_at", weekAgoIso)
        .order("completed_at", { ascending: false })
        .limit(50_000),
    ]);

  const mealsByUser = groupByUserId(mealsRes.data ?? []);
  const weightsByUser = groupByUserId(weightsRes.data ?? []);
  const workoutsByUser = groupByUserId(workoutsRes.data ?? []);
  const priorWorkoutsByUser = groupByUserId(priorWorkoutsRes.data ?? []);

  for (const userId of userIds) {
    const userMeals = mealsByUser.get(userId) ?? [];
    const userWeights = weightsByUser.get(userId) ?? [];
    const userWorkouts = workoutsByUser.get(userId) ?? [];
    const userPriorWorkouts = priorWorkoutsByUser.get(userId) ?? [];

    const daysLogged = new Set<string>();
    for (const m of userMeals as { eaten_at: string }[])
      daysLogged.add(m.eaten_at.slice(0, 10));
    for (const w of userWorkouts as { completed_at: string }[])
      daysLogged.add(w.completed_at.slice(0, 10));

    const workoutCount = userWorkouts.length;
    const weights = (userWeights as { weight_kg: number }[]).map((w) =>
      Number(w.weight_kg)
    );
    const weightDelta =
      weights.length >= 2 ? weights[weights.length - 1]! - weights[0]! : null;

    const prsThisWeek = countPrsFromSessions(
      userWorkouts as PrSession[],
      userPriorWorkouts as PrSession[]
    );

    const body = composeRecap(
      daysLogged.size,
      workoutCount,
      weightDelta,
      prsThisWeek
    );

    // Send one message per token owned by this user (multiple devices).
    for (const tok of (tokens ?? []).filter((t) => t.user_id === userId)) {
      messages.push({
        to: tok.expo_token,
        title: "Your week in SE7A",
        body,
        sound: "default",
      });
    }
  }

  // Expo Push API accepts up to 100 messages per call.
  const results: unknown[] = [];
  for (let i = 0; i < messages.length; i += 100) {
    const batch = messages.slice(i, i + 100);
    const res = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(batch),
    });
    const body = await res.json().catch(() => null);
    results.push(body);
  }

  return NextResponse.json({
    ok: true,
    users_processed: userIds.length,
    messages_sent: messages.length,
    expo_responses: results,
  });
}

function composeRecap(
  daysLogged: number,
  workoutCount: number,
  weightDelta: number | null,
  prsThisWeek: number
): string {
  const parts: string[] = [];
  parts.push(`${daysLogged}/7 days logged`);
  if (workoutCount > 0) parts.push(`${workoutCount} workout${workoutCount === 1 ? "" : "s"}`);
  if (prsThisWeek > 0) {
    parts.push(`${prsThisWeek} PR${prsThisWeek === 1 ? "" : "s"}`);
  }
  if (weightDelta !== null) {
    const sign = weightDelta > 0 ? "+" : "";
    parts.push(`${sign}${weightDelta.toFixed(1)} kg`);
  }
  const stats = parts.join(" · ");
  const bonus =
    prsThisWeek > 0
      ? "Real progress on the bar."
      : daysLogged >= 5
        ? "Above the ~4-day median. That's the win."
        : daysLogged >= 3
          ? "Push to 5+ next week."
          : "Small step this week is fine. Try one scan a day.";
  return `${stats}. ${bonus}`;
}

type PrSession = {
  completed_at: string;
  exercises: { name?: string; sets?: { weight_kg?: number }[] }[] | null;
};

function groupByUserId<T extends { user_id: string }>(
  rows: T[]
): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(row.user_id);
    if (list) list.push(row);
    else out.set(row.user_id, [row]);
  }
  return out;
}

function countPrsFromSessions(
  thisWeek: PrSession[],
  prior: PrSession[]
): number {
  if (thisWeek.length === 0) return 0;

  const priorBest = new Map<string, number>();
  for (const s of prior) {
    for (const ex of s.exercises ?? []) {
      const name = ex.name?.trim();
      if (!name) continue;
      for (const set of ex.sets ?? []) {
        const w = Number(set.weight_kg);
        if (!Number.isFinite(w) || w <= 0) continue;
        priorBest.set(name, Math.max(priorBest.get(name) ?? 0, w));
      }
    }
  }

  const brokenThisWeek = new Set<string>();
  for (const s of thisWeek) {
    for (const ex of s.exercises ?? []) {
      const name = ex.name?.trim();
      if (!name) continue;
      for (const set of ex.sets ?? []) {
        const w = Number(set.weight_kg);
        if (!Number.isFinite(w) || w <= 0) continue;
        const priorW = priorBest.get(name) ?? 0;
        if (w > priorW) brokenThisWeek.add(name);
      }
    }
  }
  return brokenThisWeek.size;
}
