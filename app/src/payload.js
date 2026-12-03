// Pure: normalized health reads -> one /ingest/health body. No React Native imports, so node:test runs it
// (test/app-payload.test.js checks the result against the server's own validateIngest).
// Input, the same from Health Connect (health.android.js) and HealthKit (health.ios.js):
//   steps [{date, count}]  (already summed per local date by the platform, which de-duplicates sources)
//   sleep [{start, end}]   weights [{time, kg}]   workouts [{id, type, start, end, source?}]
// Ranges mirror src/lib/validate.js. Out-of-range values are dropped so one odd record can't fail the whole sync.

const pad = (n) => String(n).padStart(2, "0");
export const localDate = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const round2 = (x) => Math.round(x * 100) / 100;
const inRange = (x, min, max) => Number.isFinite(x) && x >= min && x <= max;
const ms = (t) => new Date(t).getTime();

export function buildPayload({ steps = [], sleep = [], weights = [], workouts = [] }) {
  const days = new Map();
  const day = (date) => days.get(date) ?? days.set(date, { date }).get(date);

  for (const s of steps) {
    const n = Math.round(s.count);
    if (inRange(n, 0, 100000)) day(s.date).steps = n;
  }
  // A night counts on the date you wake up. ponytail: overlapping sessions from two apps add up; >24h is dropped below.
  const sleepByDate = new Map();
  for (const s of sleep) {
    const h = (ms(s.end) - ms(s.start)) / 3600000;
    if (h > 0) sleepByDate.set(localDate(s.end), (sleepByDate.get(localDate(s.end)) ?? 0) + h);
  }
  for (const [date, h] of sleepByDate) if (inRange(round2(h), 0, 24)) day(date).sleep_hours = round2(h);
  // The last weigh-in of each local date.
  for (const w of [...weights].sort((a, b) => ms(a.time) - ms(b.time))) {
    const date = localDate(w.time);
    if (inRange(w.kg, 20, 300)) Object.assign(day(date), { weight_kg: round2(w.kg), weight_date: date });
  }

  const outDays = [...days.values()].filter((d) => Object.keys(d).length > 1).sort((a, b) => a.date.localeCompare(b.date));
  const outWorkouts = workouts
    .filter((w) => typeof w.id === "string" && w.id.length >= 1 && w.id.length <= 100 && w.type && ms(w.end) >= ms(w.start))
    .map((w) => ({
      external_id: w.id,
      type: String(w.type).slice(0, 50),
      start_at: new Date(w.start).toISOString(),
      end_at: new Date(w.end).toISOString(),
      ...(w.source ? { source_app: String(w.source).slice(0, 60) } : {}),
    }));

  if (!outDays.length && !outWorkouts.length) return null;
  return { ...(outDays.length ? { days: outDays } : {}), ...(outWorkouts.length ? { workouts: outWorkouts } : {}) };
}
