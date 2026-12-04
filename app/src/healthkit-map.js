// Pure: raw HealthKit results -> the normalized shape payload.js takes. Kept apart from health.ios.js (which
// imports the native library) so node:test can run it (test/app-healthkit.test.js).
// activityNames: WorkoutActivityType value -> name (the library's enum, passed in to stay import-free).

import { localDate, sleepDay } from "./payload.js";

// HKCategoryValueSleepAnalysis values.
const IN_BED = 0;
const ASLEEP_UNSPECIFIED = 1;
const AWAKE = 2;
const STAGES = [3, 4, 5]; // core, deep, REM (Apple Watch)
// Per sleep day the best kind present wins: Watch stages, else a one-block "asleep", else iPhone-only "in bed".
// ponytail: a Watch that stops mid-night leaves the rest of that night uncounted; fill gaps if users hit it.
const PREFERENCE = [STAGES, [ASLEEP_UNSPECIFIED], [IN_BED]];

// HealthKit quantity -> kcal / km. Unknown units give undefined (left out, not guessed).
const KCAL = { kcal: 1, Cal: 1, cal: 0.001, kJ: 1 / 4.184, J: 1 / 4184 };
// The library reports workout totals as "kcal" and "meters" (WorkoutProxy.swift); the rest are for safety.
const KM = { meters: 0.001, m: 0.001, km: 1, mi: 1.609344, yd: 0.0009144, ft: 0.0003048 };
const inUnit = (q, table) => (q && table[q.unit] ? q.quantity * table[q.unit] : undefined);

// since: the sync window start. Steps before it and sleep days before it are dropped: they were read only to
// complete the first night, and a partial day would overwrite the server's full value for that date.
export function fromHealthKit({ stepStats = [], sleepSamples = [], weightSamples = [], workouts = [] }, activityNames, since) {
  const firstDay = since && localDate(since);
  const byDay = new Map();
  for (const smp of sleepSamples) {
    const day = sleepDay(smp.endDate);
    if (smp.value === AWAKE || (firstDay && day < firstDay)) continue;
    (byDay.get(day) ?? byDay.set(day, []).get(day)).push(smp);
  }
  return {
    // Statistics collection = HealthKit's own de-duplicated daily sum (iPhone + Watch counted once).
    steps: stepStats.filter((s) => s.sumQuantity && s.startDate && (!since || s.startDate >= since)).map((s) => ({ date: localDate(s.startDate), count: s.sumQuantity.quantity })),
    sleep: [...byDay.values()]
      .flatMap((day) => PREFERENCE.map((kinds) => day.filter((smp) => kinds.includes(smp.value))).find((x) => x.length) ?? [])
      .map((smp) => ({ start: smp.startDate, end: smp.endDate })), // payload.js merges overlaps per sleep day
    weights: weightSamples.map((s) => ({ time: s.startDate, kg: s.quantity })),
    workouts: workouts.map((w) => ({
      id: w.uuid,
      type: activityNames[w.workoutActivityType] ?? "other",
      start: w.startDate,
      end: w.endDate,
      source: w.sourceRevision?.source?.bundleIdentifier,
      kcal: inUnit(w.totalEnergyBurned, KCAL),
      km: inUnit(w.totalDistance, KM),
    })),
  };
}
