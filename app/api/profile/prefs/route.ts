import { NextResponse } from "next/server";
import { z } from "zod";
import { getRouteClient } from "@/lib/supabase/server";
import {
  TARGET_KEYS,
  computeTargetsForProfile,
  readCustomTargets,
  resolveTargetEdit,
  withCustomTargets,
} from "@/lib/customTargets";

export const runtime = "nodejs";

/**
 * Small partial-update endpoint for notification preferences and
 * timezone. Distinct from the full /api/profile write (which recomputes
 * macros) so the mobile app can call this on every boot without cost.
 */
const prefsSchema = z.object({
  notification_prefs: z
    .object({
      streak_at_risk: z.boolean().optional(),
      lunch_nudge: z.boolean().optional(),
      weigh_in: z.boolean().optional(),
      pr_celebration: z.boolean().optional(),
      plan_your_week: z.boolean().optional(),
      weekly_recap: z.boolean().optional(),
    })
    .optional(),
  tz_offset_min: z.number().int().min(-14 * 60).max(14 * 60).optional(),
  // Optional absolute target weight for the projection chart. Nullable
  // so the user can clear it. Not touched by the /api/profile macro
  // recompute — it only powers ETA + goal-line rendering.
  goal_weight_kg: z.number().positive().max(500).nullable().optional(),
  // City + country for prayer-time auto-detection during Ramadan.
  // Nullable so the user can clear either field. Free-form text —
  // Aladhan resolves the city; we don't validate against a list.
  city: z.string().trim().max(80).nullable().optional(),
  country: z.string().trim().max(80).nullable().optional(),
  // When true, Home's daily kcal ring adds today's active energy +
  // cardio session kcal_burned on top of the onboarding target.
  add_cardio_to_target: z.boolean().optional(),
  // Direct macro-target overrides. The onboarding POST writes these
  // via computeTargets(); the Edit Nutrition Goals screen lets a user
  // override them without re-running onboarding. Server clamps to
  // plausible ranges.
  daily_kcal_target: z.number().int().min(800).max(6000).nullable().optional(),
  daily_protein_g: z.number().int().min(20).max(400).nullable().optional(),
  daily_carb_g: z.number().int().min(0).max(800).nullable().optional(),
  daily_fat_g: z.number().int().min(10).max(300).nullable().optional(),
});

export async function POST(request: Request) {
  const supabase = getRouteClient(request);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = prefsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  // Merge notification_prefs so we only overwrite the fields the caller
  // actually specified. jsonb merge via `||` in Postgres would be cleaner
  // but we don't have a helper for that on the JS client, so we read →
  // merge → write.
  const patch: Record<string, unknown> = {};
  if (parsed.data.tz_offset_min != null) {
    patch.tz_offset_min = parsed.data.tz_offset_min;
  }
  if (parsed.data.goal_weight_kg !== undefined) {
    patch.goal_weight_kg = parsed.data.goal_weight_kg;
  }
  if (parsed.data.city !== undefined) {
    patch.city = parsed.data.city === "" ? null : parsed.data.city;
  }
  if (parsed.data.country !== undefined) {
    patch.country = parsed.data.country === "" ? null : parsed.data.country;
  }
  if (parsed.data.add_cardio_to_target !== undefined) {
    patch.add_cardio_to_target = parsed.data.add_cardio_to_target;
  }
  if (TARGET_KEYS.some((k) => parsed.data[k] !== undefined)) {
    const { data: profile, error: readErr } = await supabase
      .from("profiles")
      .select(
        "sex, birthdate, height_cm, weight_kg, activity_level, goal, goal_rate_kg_per_week, daily_kcal_target, daily_protein_g, daily_carb_g, daily_fat_g, onboarding_meta"
      )
      .eq("user_id", user.id)
      .maybeSingle();
    if (readErr || !profile) {
      return NextResponse.json(
        { error: "profile_not_found", details: readErr?.message },
        { status: readErr ? 500 : 404 }
      );
    }
    const edit = resolveTargetEdit({
      input: parsed.data,
      stored: profile,
      custom: readCustomTargets(profile.onboarding_meta),
      computed: computeTargetsForProfile(profile),
    });
    Object.assign(patch, edit.values);
    patch.onboarding_meta = withCustomTargets(
      profile.onboarding_meta,
      edit.custom
    );
  }
  if (parsed.data.notification_prefs) {
    const { data: current } = await supabase
      .from("profiles")
      .select("notification_prefs")
      .eq("user_id", user.id)
      .maybeSingle();
    const merged = {
      ...(current?.notification_prefs ?? {}),
      ...parsed.data.notification_prefs,
    };
    patch.notification_prefs = merged;
  }

  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ ok: true, no_op: true });
  }

  const { error } = await supabase
    .from("profiles")
    .update(patch)
    .eq("user_id", user.id);
  if (error) {
    return NextResponse.json(
      { error: "save_failed", details: error.message },
      { status: 500 }
    );
  }
  return NextResponse.json({ ok: true, patched: Object.keys(patch) });
}

export async function GET(request: Request) {
  const supabase = getRouteClient(request);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { data } = await supabase
    .from("profiles")
    .select(
      "notification_prefs, tz_offset_min, goal_weight_kg, city, country, add_cardio_to_target, height_cm, daily_kcal_target, daily_protein_g, daily_carb_g, daily_fat_g"
    )
    .eq("user_id", user.id)
    .maybeSingle();

  return NextResponse.json({
    notification_prefs: data?.notification_prefs ?? {},
    tz_offset_min: data?.tz_offset_min ?? 0,
    goal_weight_kg: data?.goal_weight_kg ?? null,
    city: data?.city ?? null,
    country: data?.country ?? null,
    add_cardio_to_target: data?.add_cardio_to_target ?? false,
    height_cm: data?.height_cm ?? null,
    daily_kcal_target: data?.daily_kcal_target ?? null,
    daily_protein_g: data?.daily_protein_g ?? null,
    daily_carb_g: data?.daily_carb_g ?? null,
    daily_fat_g: data?.daily_fat_g ?? null,
  });
}
