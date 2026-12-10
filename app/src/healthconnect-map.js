// Pure: Health Connect permission and aggregate results -> what health.android.js needs. Kept apart from the native
// library so node:test can run it (test/app-healthconnect.test.js).

// BackgroundAccessPermission (#114) is not a data type but is asked the same way: once, from every user. Without it
// only the automatic sync stops; the button still works.
export const TYPES = ["Steps", "SleepSession", "Weight", "ExerciseSession", "Distance", "ActiveCaloriesBurned", "TotalCaloriesBurned", "HeartRate", "BackgroundAccessPermission"];

// What the first build asked for (once, without recording that it asked).
const FIRST_BUILD = ["Steps", "SleepSession", "Weight", "ExerciseSession"];

// Types to show the permission screen for: not granted and never asked. `asked` is what earlier syncs already
// requested (null: nothing recorded), so a declined type isn't asked on every sync, but a type added in a later
// build still is (#55). A user with grants but no record came from the first build, which asked FIRST_BUILD.
// With nothing granted the record is ignored and everything is asked again (as before #55), so a user who backed
// out of the screen can still get it back; Health Connect itself stops showing it after repeated denials.
export const hasRead = (granted, type) => granted.some((g) => g.accessType === "read" && g.recordType === type);
export const toRequest = (granted, asked) => {
  if (!granted.length) return [...TYPES];
  // No data type readable (e.g. only the background permission left): ask again for everything not granted.
  if (!canSync(granted)) return TYPES.filter((t) => !hasRead(granted, t));
  const offered = asked ?? FIRST_BUILD;
  return TYPES.filter((t) => !offered.includes(t) && !hasRead(granted, t));
};

// Distance and calories only make sense next to a workout, so syncing needs one of the first build's types.
export const canSync = (granted) => FIRST_BUILD.some((t) => hasRead(granted, t));

export const hasBackground = (granted) => hasRead(granted, "BackgroundAccessPermission");

// The stored list of offered types; anything unreadable counts as nothing recorded (null).
export function parseAsked(raw) {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) && v.every((t) => typeof t === "string") ? v : null;
  } catch {
    return null;
  }
}

// An aggregate counts only when some app wrote it: without data origins it is empty or derived by Health Connect
// (total calories estimated from basal rate), which would show a workout's calories that no app measured.
const written = (r) => (r?.dataOrigins?.length ? r : undefined);
const positive = (x) => (Number.isFinite(x) && x > 0 ? x : undefined);

// One workout's aggregates over its session time -> {distance_km?, energy_kcal?}. Active calories first, like iOS
// (HealthKit's workout energy is active energy), total calories only when no app wrote active calories.
// "failed" marks an aggregate that threw: unlike "no data", it must not fall back (total calories include basal
// energy and would replace the saved active calories on the next resend), so calories are left out entirely.
export function workoutTotals({ distance, active, total } = {}) {
  const ok = (r) => (r === "failed" ? undefined : r);
  const km = positive(written(ok(distance))?.DISTANCE?.inKilometers);
  const kcal = active === "failed" ? undefined
    : positive(written(active)?.ACTIVE_CALORIES_TOTAL?.inKilocalories) ?? positive(written(ok(total))?.ENERGY_TOTAL?.inKilocalories);
  return { ...(km !== undefined ? { distance_km: km } : {}), ...(kcal !== undefined ? { energy_kcal: kcal } : {}) };
}
