import {
  ageFromBirthdate,
  computeTargets,
  type ActivityLevel,
  type Goal,
  type MacroTargets,
  type Sex,
} from "./macros";

/**
 * Daily targets the user typed in Edit goals. They live in
 * profiles.onboarding_meta.custom_targets, so an automatic recompute
 * (such as a weigh-in) can tell them apart from computed targets.
 */
export const TARGET_KEYS = [
  "daily_kcal_target",
  "daily_protein_g",
  "daily_carb_g",
  "daily_fat_g",
] as const;

export type TargetKey = (typeof TARGET_KEYS)[number];
export type Targets = Record<TargetKey, number>;
type Meta = Record<string, unknown> | null | undefined;

export function readCustomTargets(meta: Meta): Partial<Targets> {
  const raw = meta?.custom_targets;
  if (!raw || typeof raw !== "object") return {};
  const out: Partial<Targets> = {};
  for (const k of TARGET_KEYS) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

/** Copy of `meta` with its custom targets replaced (removed when empty). */
export function withCustomTargets(
  meta: Meta,
  custom: Partial<Targets>
): Record<string, unknown> {
  const { custom_targets: _old, ...rest } = meta ?? {};
  return Object.keys(custom).length > 0
    ? { ...rest, custom_targets: custom }
    : rest;
}

/** Computed targets, except where the user set their own. */
export function applyCustomTargets(
  computed: Targets,
  custom: Partial<Targets>
): Targets {
  const out = {} as Targets;
  for (const k of TARGET_KEYS) out[k] = custom[k] ?? computed[k];
  return out;
}

/**
 * Work out what an Edit goals save should store. The form always sends
 * all four fields, so a number only counts as custom when it differs
 * from what was stored, or was custom already. An empty field (null)
 * goes back to the computed value.
 */
export function resolveTargetEdit(args: {
  input: Partial<Record<TargetKey, number | null>>;
  stored: Partial<Record<TargetKey, number | null>>;
  custom: Partial<Targets>;
  computed: Targets | null;
}): {
  values: Partial<Record<TargetKey, number | null>>;
  custom: Partial<Targets>;
} {
  const custom = { ...args.custom };
  const values: Partial<Record<TargetKey, number | null>> = {};
  for (const k of TARGET_KEYS) {
    const next = args.input[k];
    if (next === undefined) continue;
    if (next === null) {
      delete custom[k];
      values[k] = args.computed?.[k] ?? null;
    } else {
      if (next !== args.stored[k] || custom[k] !== undefined) custom[k] = next;
      values[k] = next;
    }
  }
  return { values, custom };
}

/** Targets from a profile row, or null while the profile is incomplete. */
export function computeTargetsForProfile(p: {
  sex?: string | null;
  birthdate?: string | null;
  height_cm?: number | string | null;
  weight_kg?: number | string | null;
  activity_level?: string | null;
  goal?: string | null;
  goal_rate_kg_per_week?: number | string | null;
}): MacroTargets | null {
  if (
    !p.sex ||
    !p.birthdate ||
    !p.height_cm ||
    !p.weight_kg ||
    !p.activity_level ||
    !p.goal
  ) {
    return null;
  }
  return computeTargets({
    sex: p.sex as Sex,
    age: ageFromBirthdate(p.birthdate),
    height_cm: Number(p.height_cm),
    weight_kg: Number(p.weight_kg),
    activity_level: p.activity_level as ActivityLevel,
    goal: p.goal as Goal,
    goal_rate_kg_per_week: Number(p.goal_rate_kg_per_week ?? 0),
  });
}
