// Pure: raw HealthKit results -> the normalized shape payload.js takes. Kept apart from health.ios.js (which
// imports the native library) so node:test can run it (test/app-healthkit.test.js).
// activityNames: WorkoutActivityType value -> name (the library's enum, passed in to stay import-free).

import { localDate } from "./payload.js";

// HKCategoryValueSleepAnalysis: 0 inBed, 1 asleepUnspecified, 2 awake, 3 asleepCore, 4 asleepDeep, 5 asleepREM.
const ASLEEP = new Set([1, 3, 4, 5]);

export function fromHealthKit({ stepStats = [], sleepSamples = [], weightSamples = [], workouts = [] }, activityNames) {
  return {
    // Statistics collection = HealthKit's own de-duplicated daily sum (iPhone + Watch counted once).
    steps: stepStats.filter((s) => s.sumQuantity).map((s) => ({ date: localDate(s.startDate), count: s.sumQuantity.quantity })),
    // Stages and the iPhone's "asleep" overlap; payload.js merges overlaps per wake date.
    sleep: sleepSamples.filter((s) => ASLEEP.has(s.value)).map((s) => ({ start: s.startDate, end: s.endDate })),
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
