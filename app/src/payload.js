// Pure: normalized health reads -> one /ingest/health body. No React Native imports, so node:test runs it
// (test/app-payload.test.js checks the result against the server's own validateIngest).
// Input, the same from Health Connect (health.android.js) and HealthKit (health.ios.js):
//   steps [{date, count}]  (already summed per local date by the platform, which de-duplicates sources)
//   sleep [{start, end}]   weights [{time, kg}]   workouts [{id, type, start, end, source?, distance_km?, energy_kcal?}]
// Limits mirror src/lib/validate.js (the app bundle can't import server code; the test keeps them equal).
// Out-of-range values are dropped and workouts capped, so one odd record can't fail the whole sync. Dates are not
// capped: reads end at the device's now, and only a clock more than a day ahead makes the server refuse them.
export const LIMITS = {
  ranges: { weight_kg: [20, 300], steps: [0, 100000], sleep_hours: [0, 24] },
  chars: { external_id: 100, type: 50, source_app: 60 },
  workoutRanges: { distance_km: [0, 1000], energy_kcal: [0, 20000] },
  maxWorkouts: 100,
};

const pad = (n) => String(n).padStart(2, "0");
export const localDate = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
// Start of a sync window of `days` local dates, today included.
export const syncStart = (days, now = new Date()) => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (days - 1));
  return d;
};
// One name per sport across platforms: iOS gives camelCase (traditionalStrengthTraining), Android UPPER_SNAKE
// (STRENGTH_TRAINING). Both become snake_case, then the common sports with different names are folded together.
const WORKOUT_ALIASES = {
  traditional_strength_training: "strength_training", functional_strength_training: "strength_training", weightlifting: "strength_training",
  biking: "cycling", biking_stationary: "cycling", running_treadmill: "running",
  swimming_pool: "swimming", swimming_open_water: "swimming", other_workout: "other",
};
export const workoutType = (name) => {
  const snake = String(name).replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return WORKOUT_ALIASES[snake] ?? snake;
};
// The "sleep day" a sleep sample counts toward: the local date of its end, except that anything ending after
// 18:00 counts toward the next day (the night you are going into). No night-grouping guesswork: a night broken by
// a long awake stretch, or split into stages around midnight, still lands on the date you wake up.
const EVENING_SHIFT_MS = 6 * 3600000;
export const sleepDay = (end) => localDate(new Date(end).getTime() + EVENING_SHIFT_MS);
const round2 = (x) => Math.round(x * 100) / 100;
const inRange = (x, [min, max]) => Number.isFinite(x) && x >= min && x <= max;
const { ranges, chars, workoutRanges } = LIMITS;
// Distance and calories are optional: an odd value drops only that field, never the workout.
const totals = (w) => Object.fromEntries(Object.entries(workoutRanges)
  .filter(([key, range]) => inRange(w[key], range)).map(([key]) => [key, round2(w[key])]));
const ms = (t) => new Date(t).getTime();

export function buildPayload({ steps = [], sleep = [], weights = [], workouts = [] }) {
  const days = new Map();
  const day = (date) => days.get(date) ?? days.set(date, { date }).get(date);

  for (const s of steps) {
    const n = Math.round(s.count);
    if (inRange(n, ranges.steps)) day(s.date).steps = n;
  }
  // Two apps often write the same night, so overlapping sleep of a sleep day is merged before summing
  // (steps get the same de-duplication from the platform's aggregate).
  const sleepByDate = new Map();
  for (const s of [...sleep].sort((a, b) => ms(a.start) - ms(b.start))) {
    if (!(ms(s.end) > ms(s.start))) continue;
    const date = sleepDay(s.end);
    const spans = sleepByDate.get(date) ?? sleepByDate.set(date, []).get(date);
    const last = spans.at(-1);
    if (last && ms(s.start) <= last[1]) last[1] = Math.max(last[1], ms(s.end));
    else spans.push([ms(s.start), ms(s.end)]);
  }
  for (const [date, spans] of sleepByDate) {
    const h = round2(spans.reduce((t, [a, b]) => t + b - a, 0) / 3600000);
    if (inRange(h, ranges.sleep_hours)) day(date).sleep_hours = h;
  }
  // The last weigh-in of each local date.
  for (const w of [...weights].sort((a, b) => ms(a.time) - ms(b.time))) {
    const date = localDate(w.time);
    if (inRange(w.kg, ranges.weight_kg)) Object.assign(day(date), { weight_kg: round2(w.kg), weight_date: date });
  }

  const outDays = [...days.values()].filter((d) => Object.keys(d).length > 1).sort((a, b) => a.date.localeCompare(b.date));
  const outWorkouts = workouts
    .filter((w) => typeof w.id === "string" && w.id.length >= 1 && w.id.length <= chars.external_id && w.type && ms(w.end) >= ms(w.start))
    .sort((a, b) => ms(b.start) - ms(a.start))
    .slice(0, LIMITS.maxWorkouts) // newest kept, older dropped. ponytail: one request; #20 backfill splits requests
    .map((w) => ({
      external_id: w.id,
      type: workoutType(w.type).slice(0, chars.type),
      start_at: new Date(w.start).toISOString(),
      end_at: new Date(w.end).toISOString(),
      ...totals(w),
      ...(w.source ? { source_app: String(w.source).slice(0, chars.source_app) } : {}),
    }));

  if (!outDays.length && !outWorkouts.length) return null;
  return { ...(outDays.length ? { days: outDays } : {}), ...(outWorkouts.length ? { workouts: outWorkouts } : {}) };
}
