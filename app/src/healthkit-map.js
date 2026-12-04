// Pure: raw HealthKit results -> the normalized shape payload.js takes. Kept apart from health.ios.js (which
// imports the native library) so node:test can run it (test/app-healthkit.test.js).
// activityNames: WorkoutActivityType value -> name (the library's enum, passed in to stay import-free).

import { localDate } from "./payload.js";

// HKCategoryValueSleepAnalysis: 0 inBed, 1 asleepUnspecified, 2 awake, 3 asleepCore, 4 asleepDeep, 5 asleepREM.
// Per night, the best kind present wins: Watch stages, else a one-block "asleep", else iPhone-only "in bed".
// Nights are grouped from asleep samples only; "in bed" joins only where nothing asleep overlaps it, so it can't
// bridge a separate nap into the night. Awake (2) is never counted.
const SLEEP_PREFERENCE = [[3, 4, 5], [1], [0]];
const ASLEEP = [1, 3, 4, 5];
const overlaps = (a, b) => a.startDate < b.endDate && b.startDate < a.endDate;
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
  const asleep = sleepSamples.filter((s) => ASLEEP.includes(s.value));
  const inBedAlone = sleepSamples.filter((s) => s.value === 0 && !asleep.some((a) => overlaps(a, s)));
  return {
    // Statistics collection = HealthKit's own de-duplicated daily sum (iPhone + Watch counted once).
    steps: stepStats.filter((s) => s.sumQuantity && s.startDate).map((s) => ({ date: localDate(s.startDate), count: s.sumQuantity.quantity })),
    sleep: nights([...asleep, ...inBedAlone])
      .map((n) => SLEEP_PREFERENCE.map((vs) => n.samples.filter((s) => vs.includes(s.value))).find((x) => x.length))
      .map((pick) => ({ pick, wake: new Date(Math.max(...pick.map((s) => s.endDate))) }))
      .filter(({ wake }) => !since || wake >= since)
      .flatMap(({ pick, wake }) => pick.map((s) => ({ start: s.startDate, end: s.endDate, wake }))), // payload.js merges overlaps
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
