// Pure: Health Connect permission and aggregate results -> what health.android.js needs. Kept apart from the native
// library so node:test can run it (test/app-healthconnect.test.js).

export const TYPES = ["Steps", "SleepSession", "Weight", "ExerciseSession", "Distance", "ActiveCaloriesBurned", "TotalCaloriesBurned"];

// What the first build asked for (once, without recording that it asked).
const FIRST_BUILD = ["Steps", "SleepSession", "Weight", "ExerciseSession"];

// Types to show the permission screen for: not granted and never asked. `asked` is what earlier syncs already
// requested (null: nothing recorded), so a declined type isn't asked on every sync, but a type added in a later
// build still is (#55). A user with grants but no record came from the first build, which asked FIRST_BUILD.
export const toRequest = (granted, asked) => {
  const offered = asked ?? (granted.length ? FIRST_BUILD : []);
  return TYPES.filter((t) => !offered.includes(t) && !granted.some((g) => g.accessType === "read" && g.recordType === t));
};

// An aggregate counts only when some app wrote it: without data origins it is empty or derived by Health Connect
// (total calories estimated from basal rate), which would show a workout's calories that no app measured.
const written = (r) => (r?.dataOrigins?.length ? r : undefined);
const positive = (x) => (Number.isFinite(x) && x > 0 ? x : undefined);

// One workout's aggregates over its session time -> {distance_km?, energy_kcal?}. Active calories first, like iOS
// (HealthKit's workout energy is active energy), total calories only when no app wrote active calories.
export function workoutTotals({ distance, active, total } = {}) {
  const km = positive(written(distance)?.DISTANCE?.inKilometers);
  const kcal = positive(written(active)?.ACTIVE_CALORIES_TOTAL?.inKilocalories) ?? positive(written(total)?.ENERGY_TOTAL?.inKilocalories);
  return { ...(km !== undefined ? { distance_km: km } : {}), ...(kcal !== undefined ? { energy_kcal: kcal } : {}) };
}
