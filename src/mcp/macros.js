export const ACTIVITIES = ["sedentary", "light", "moderate", "high", "athlete"];
export const GOALS = ["cut", "maintain", "bulk"];
// Mifflin-St Jeor BMR x activity factor, then goal adjustment. A rough estimate, not medical advice.
const ACTIVITY = { sedentary: 1.2, light: 1.375, moderate: 1.55, high: 1.725, athlete: 1.9 };
const GOAL = { cut: 0.8, maintain: 1.0, bulk: 1.1 };
const PROTEIN_G_PER_KG = 2.2;
const FAT_G_PER_KG = 0.8;

export function calcMacros({ sex, age, height_cm, weight_kg, activity, goal }) {
  const ok = (v, a, b) => typeof v === "number" && Number.isFinite(v) && v >= a && v <= b;
  if (sex !== "male" && sex !== "female") throw new Error("invalid_sex");
  if (!ok(age, 14, 100)) throw new Error("invalid_age");
  if (!ok(height_cm, 100, 250)) throw new Error("invalid_height_cm");
  if (!ok(weight_kg, 20, 300)) throw new Error("invalid_weight_kg");
  if (!(activity in ACTIVITY)) throw new Error("invalid_activity");
  if (!(goal in GOAL)) throw new Error("invalid_goal");

  const bmr = 10 * weight_kg + 6.25 * height_cm - 5 * age + (sex === "male" ? 5 : -161);
  const tdee = bmr * ACTIVITY[activity];
  const kcal = tdee * GOAL[goal];
  const protein = PROTEIN_G_PER_KG * weight_kg;
  const fat = FAT_G_PER_KG * weight_kg;
  const carbs = Math.max(0, (kcal - protein * 4 - fat * 9) / 4);
  return {
    bmr: Math.round(bmr), tdee: Math.round(tdee), kcal: Math.round(kcal),
    protein_g: Math.round(protein), fat_g: Math.round(fat), carbs_g: Math.round(carbs),
  };
}
