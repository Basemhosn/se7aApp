import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyCustomTargets,
  readCustomTargets,
  resolveTargetEdit,
  withCustomTargets,
} from "./customTargets";

const computed = {
  daily_kcal_target: 1640,
  daily_protein_g: 150,
  daily_carb_g: 145,
  daily_fat_g: 50,
};

test("only the field the user changed becomes custom", () => {
  const r = resolveTargetEdit({
    input: { ...computed, daily_kcal_target: 2000 },
    stored: computed,
    custom: {},
    computed,
  });
  assert.deepEqual(r.custom, { daily_kcal_target: 2000 });
});

test("a weigh-in keeps custom targets and updates the rest", () => {
  const r = applyCustomTargets(
    { ...computed, daily_kcal_target: 1600, daily_protein_g: 148 },
    { daily_kcal_target: 2000 }
  );
  assert.equal(r.daily_kcal_target, 2000);
  assert.equal(r.daily_protein_g, 148);
});

test("clearing a field goes back to the computed value", () => {
  const r = resolveTargetEdit({
    input: { daily_kcal_target: null },
    stored: { ...computed, daily_kcal_target: 2000 },
    custom: { daily_kcal_target: 2000 },
    computed,
  });
  assert.equal(r.values.daily_kcal_target, 1640);
  assert.deepEqual(r.custom, {});
});

test("saving an unchanged custom value keeps it custom", () => {
  const r = resolveTargetEdit({
    input: { daily_kcal_target: 2000 },
    stored: { daily_kcal_target: 2000 },
    custom: { daily_kcal_target: 2000 },
    computed,
  });
  assert.deepEqual(r.custom, { daily_kcal_target: 2000 });
});

test("other onboarding answers survive, and bad values are ignored", () => {
  const meta = { halal_pref: "halal", custom_targets: { daily_fat_g: "x" } };
  assert.deepEqual(readCustomTargets(meta), {});
  assert.deepEqual(withCustomTargets(meta, {}), { halal_pref: "halal" });
});
