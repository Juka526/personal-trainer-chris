// Pure: heart rate during workouts (#125 stage 2). Zones are % of max HR; max HR is estimated from age
// (Tanaka 2001: 208 - 0.7 x age) until the user can set their own. Used by GET /ingest/workouts.

export const HR_ZONES = [0.5, 0.6, 0.7, 0.8, 0.9]; // lower edges of zones 1..5 as a share of max HR

// -> bpm, or null without a usable birth year (age 14..100; the service is 14+).
export function hrMaxFromBirthYear(birthYear, now = new Date()) {
  const age = Number.isInteger(birthYear) ? now.getUTCFullYear() - birthYear : NaN;
  return age >= 14 && age <= 100 ? Math.round(208 - 0.7 * age) : null;
}

// bpm: one value (or null) per bucket of bucketSec seconds. -> {avg, max, zones} or null when no bucket has a value.
// zones: seconds [below zone 1, zone 1..5], null without a max HR.
export function hrStats(bpm, bucketSec, hrMax) {
  const vals = bpm.filter((v) => v != null);
  if (!vals.length) return null;
  let zones = null;
  if (hrMax) {
    zones = Array(HR_ZONES.length + 1).fill(0);
    for (const v of vals) zones[HR_ZONES.filter((z) => v >= z * hrMax).length] += bucketSec;
  }
  return { avg: Math.round(vals.reduce((a, b) => a + b, 0) / vals.length), max: Math.max(...vals), zones };
}
