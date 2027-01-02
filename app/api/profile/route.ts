import { NextResponse } from "next/server";
import { getRouteClient } from "@/lib/supabase/server";
import { onboardingSchema } from "@/lib/schemas/profile";
import { ageFromBirthdate, computeTargets } from "@/lib/macros";
import { withCustomTargets } from "@/lib/customTargets";

export async function POST(request: Request) {
  const supabase = getRouteClient(request);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const json = await request.json().catch(() => null);
  const parsed = onboardingSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const input = parsed.data;
  const age = ageFromBirthdate(input.birthdate);
  const targets = computeTargets({
    sex: input.sex,
    age,
    height_cm: input.height_cm,
    weight_kg: input.weight_kg,
    activity_level: input.activity_level,
    goal: input.goal,
    goal_rate_kg_per_week: input.goal_rate_kg_per_week,
  });

  const updatePayload: Record<string, unknown> = {
    display_name: input.display_name ?? null,
    sex: input.sex,
    birthdate: input.birthdate,
    height_cm: input.height_cm,
    weight_kg: input.weight_kg,
    activity_level: input.activity_level,
    goal: input.goal,
    goal_rate_kg_per_week: input.goal_rate_kg_per_week,
    units: input.units,
    training_experience: input.training_experience ?? null,
    equipment_access: input.equipment_access ?? null,
    days_per_week: input.days_per_week ?? null,
    injuries: input.injuries ?? [],
    rest_day_kcal_delta: input.rest_day_kcal_delta ?? 0,
    allergies: input.allergies ?? [],
    excluded_ingredients: input.excluded_ingredients ?? [],
    daily_kcal_target: targets.daily_kcal_target,
    daily_protein_g: targets.daily_protein_g,
    daily_carb_g: targets.daily_carb_g,
    daily_fat_g: targets.daily_fat_g,
    onboarded_at: new Date().toISOString(),
  };
  // Merge onboarding_meta on top of whatever's already stored so callers
  // can send only the keys they want to update. Onboarding sets fresh
  // targets, so hand-set ones from an earlier run are dropped.
  const { data: existing } = await supabase
    .from("profiles")
    .select("onboarding_meta")
    .eq("user_id", user.id)
    .maybeSingle();
  updatePayload.onboarding_meta = {
    ...withCustomTargets(
      existing?.onboarding_meta as Record<string, unknown> | null,
      {}
    ),
    ...(input.onboarding_meta ?? {}),
  };
  const { error: updateErr } = await supabase
    .from("profiles")
    .update(updatePayload)
    .eq("user_id", user.id);
  if (updateErr) {
    return NextResponse.json(
      { error: "save_failed", details: updateErr.message },
      { status: 500 }
    );
  }

  // Record the starting weight so the trend chart has a baseline.
  const { error: weightErr } = await supabase
    .from("weight_logs")
    .insert({ user_id: user.id, weight_kg: input.weight_kg });
  if (weightErr) {
    return NextResponse.json(
      { error: "weight_log_failed", details: weightErr.message },
      { status: 500 }
    );
  }

  return NextResponse.json({
    ok: true,
    targets,
    warnings: targets.notes ?? [],
  });
}
