// Pure: raw HealthKit results -> the normalized shape payload.js takes. Kept apart from health.ios.js (which
// imports the native library) so node:test can run it (test/app-healthkit.test.js).
// activityNames: WorkoutActivityType value -> name (the library's enum, passed in to stay import-free).

import { localDate } from "./payload.js";

// HKCategoryValueSleepAnalysis: 0 inBed, 1 asleepUnspecified, 2 awake, 3 asleepCore, 4 asleepDeep, 5 asleepREM.
// Per night, the best kind present wins: Watch stages, else a one-block "asleep", else iPhone-only "in bed".
const SLEEP_PREFERENCE = [[3, 4, 5], [1], [0]];
const NIGHT_GAP_MS = 3600000; // samples closer than this belong to the same night

// HealthKit gives a night as many stage samples; group them so the whole night gets one wake date.
function nights(samples) {
  const out = [];
  for (const s of [...samples].sort((a, b) => a.startDate - b.startDate)) {
    const last = out.at(-1);
    if (last && s.startDate - last.end <= NIGHT_GAP_MS) {
      last.samples.push(s);
      if (s.endDate > last.end) last.end = s.endDate;
    } else out.push({ end: s.endDate, samples: [s] });
  }
  return out;
}

// since: drop nights that ended before the sync window (they were read only to complete the first night).
export function fromHealthKit({ stepStats = [], sleepSamples = [], weightSamples = [], workouts = [] }, activityNames, since) {
  return {
    // Statistics collection = HealthKit's own de-duplicated daily sum (iPhone + Watch counted once).
    steps: stepStats.filter((s) => s.sumQuantity).map((s) => ({ date: localDate(s.startDate), count: s.sumQuantity.quantity })),
    sleep: nights(sleepSamples)
      .filter((n) => !since || n.end >= since)
      .flatMap((n) => {
        const pick = SLEEP_PREFERENCE.map((vs) => n.samples.filter((s) => vs.includes(s.value))).find((x) => x.length) ?? [];
        return pick.map((s) => ({ start: s.startDate, end: s.endDate, wake: n.end })); // payload.js merges overlaps
      }),
    weights: weightSamples.map((s) => ({ time: s.startDate, kg: s.quantity })),
    workouts: workouts.map((w) => ({
      id: w.uuid,
      type: activityNames[w.workoutActivityType] ?? "other",
      start: w.startDate,
      end: w.endDate,
      source: w.sourceRevision?.source?.bundleIdentifier,
    })),
  };
}
