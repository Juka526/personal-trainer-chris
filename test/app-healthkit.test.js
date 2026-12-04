process.env.TZ = "Asia/Seoul";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromHealthKit } from "../app/src/healthkit-map.js";
import { buildPayload, syncStart, workoutType } from "../app/src/payload.js";
import { validateIngest } from "../src/lib/validate.js";

// #19: raw HealthKit results (Date objects, numeric enums) -> the normalized shape payload.js takes.
const ACTIVITY = { 37: "running", 52: "walking" }; // WorkoutActivityType value -> name, as the library's enum maps it
const d = (s) => new Date(s);
const sl = (value, a, b) => ({ value, startDate: d(a), endDate: d(b) });

test("steps: one daily statistic per local date; days without a sum are skipped (not a fake 0)", () => {
  const n = fromHealthKit({
    stepStats: [
      { startDate: d("2026-12-01T15:00:00Z"), sumQuantity: { unit: "count", quantity: 9000.6 } }, // 00:00 KST 12-02
      { startDate: d("2026-12-02T15:00:00Z") },
    ],
  }, ACTIVITY);
  assert.deepEqual(n.steps, [{ date: "2026-12-02", count: 9000.6 }]);
});

test("sleep: stage samples count; in bed (0) and awake (2) are left out when stages exist", () => {
  const n = fromHealthKit({
    sleepSamples: [
      sl(0, "2026-12-01T14:00:00Z", "2026-12-01T22:30:00Z"), // in bed 23:00-07:30
      sl(3, "2026-12-01T14:30:00Z", "2026-12-01T18:00:00Z"), // core 23:30-03:00
      sl(2, "2026-12-01T18:00:00Z", "2026-12-01T18:30:00Z"), // awake
      sl(5, "2026-12-01T18:30:00Z", "2026-12-01T22:00:00Z"), // REM 03:30-07:00
      // a third-party app's one-block "asleep" over the same night must not fill the awake gap
      sl(1, "2026-12-01T14:30:00Z", "2026-12-01T22:00:00Z"),
    ],
  }, ACTIVITY);
  assert.deepEqual(buildPayload(n).days, [{ date: "2026-12-02", sleep_hours: 7 }]);
});

test("sleep: a night is one wake date even when its first stages end before midnight", () => {
  const night = (bed, mid, wake) => [sl(3, bed, mid), sl(4, mid, wake)];
  const n = fromHealthKit({
    sleepSamples: [
      ...night("2026-11-30T14:00:00Z", "2026-11-30T14:50:00Z", "2026-11-30T22:00:00Z"), // 23:00-23:50, 23:50-07:00 KST
      ...night("2026-12-01T13:00:00Z", "2026-12-01T14:30:00Z", "2026-12-01T22:00:00Z"), // 22:00-23:30, 23:30-07:00 KST
    ],
  }, ACTIVITY);
  assert.deepEqual(buildPayload(n).days, [{ date: "2026-12-01", sleep_hours: 8 }, { date: "2026-12-02", sleep_hours: 9 }]);
});

test("sleep: nights waking before the sync window are dropped whole, the first night inside is kept whole", () => {
  const n = fromHealthKit({
    sleepSamples: [
      sl(3, "2026-11-29T14:00:00Z", "2026-11-29T22:00:00Z"), // woke 11-30 07:00 KST: before the window
      sl(3, "2026-11-30T13:30:00Z", "2026-11-30T15:00:00Z"), // 22:30-00:00 KST, same night as below
      sl(3, "2026-11-30T15:00:00Z", "2026-11-30T21:30:00Z"), // 00:00-06:30 KST 12-01
    ],
  }, ACTIVITY, new Date("2026-11-30T15:00:00Z")); // window starts 12-01 00:00 KST
  assert.deepEqual(buildPayload(n).days, [{ date: "2026-12-01", sleep_hours: 8 }]);
});

test("sleep: iPhone-only (bedtime tracking writes just 'in bed') falls back to in-bed time", () => {
  const n = fromHealthKit({ sleepSamples: [sl(0, "2026-12-01T14:00:00Z", "2026-12-01T21:30:00Z")] }, ACTIVITY);
  assert.deepEqual(buildPayload(n).days, [{ date: "2026-12-02", sleep_hours: 7.5 }]);
});

test("syncStart: local midnight, days-1 days back", () => {
  const start = syncStart(7, new Date("2026-12-04T03:00:00Z")); // 12:00 KST 12-04
  assert.equal(start.toISOString(), "2026-11-27T15:00:00.000Z"); // 00:00 KST 11-28
});

test("weights and workouts keep HealthKit ids and names; the result passes the server validator", () => {
  const n = fromHealthKit({
    weightSamples: [{ startDate: d("2026-12-02T00:00:00Z"), quantity: 81.7, unit: "kg" }],
    workouts: [
      { uuid: "A1", workoutActivityType: 37, startDate: d("2026-12-02T10:00:00Z"), endDate: d("2026-12-02T10:30:00Z"), sourceRevision: { source: { name: "Nike Run Club", bundleIdentifier: "com.nike.nikeplus-gps" } } },
      { uuid: "A2", workoutActivityType: 999, startDate: d("2026-12-02T11:00:00Z"), endDate: d("2026-12-02T11:30:00Z") },
    ],
  }, ACTIVITY);
  assert.deepEqual(n.weights, [{ time: d("2026-12-02T00:00:00Z"), kg: 81.7 }]);
  assert.deepEqual(n.workouts.map((w) => [w.id, w.type, w.source]), [["A1", "running", "com.nike.nikeplus-gps"], ["A2", "other", undefined]]);
  const v = validateIngest(buildPayload(n));
  assert.equal(v.ok, true, v.error);
  assert.deepEqual(v.value.days, [{ date: "2026-12-02", weight_kg: 81.7, weight_date: "2026-12-02" }]);
});

test("nothing read is empty lists", () => {
  assert.deepEqual(fromHealthKit({}, ACTIVITY), { steps: [], sleep: [], weights: [], workouts: [] });
});

// Review of 00f4a3f
test("workout types: iOS and Android names for the same sport become one name", () => {
  const same = [
    ["traditionalStrengthTraining", "STRENGTH_TRAINING", "strength_training"],
    ["functionalStrengthTraining", "WEIGHTLIFTING", "strength_training"],
    ["cycling", "BIKING", "cycling"],
    ["cycling", "BIKING_STATIONARY", "cycling"],
    ["swimming", "SWIMMING_POOL", "swimming"],
    ["running", "RUNNING_TREADMILL", "running"],
    ["highIntensityIntervalTraining", "HIGH_INTENSITY_INTERVAL_TRAINING", "high_intensity_interval_training"],
    ["other", "OTHER_WORKOUT", "other"],
  ];
  for (const [ios, android, want] of same) assert.deepEqual([workoutType(ios), workoutType(android)], [want, want], `${ios} / ${android}`);
  const body = buildPayload({ workouts: [{ id: "x", type: "traditionalStrengthTraining", start: "2026-12-02T10:00:00Z", end: "2026-12-02T11:00:00Z" }] });
  assert.equal(body.workouts[0].type, "strength_training");
});

// Review of fed412a: no night-grouping heuristics. A sleep sample belongs to the "sleep day" of its end time, where
// anything ending after 18:00 counts toward the next day (the night you are going into).
test("sleep day: a night broken by a long awake stretch still lands on one date", () => {
  const n = fromHealthKit({
    sleepSamples: [
      sl(3, "2026-11-30T14:00:00Z", "2026-11-30T22:00:00Z"), // 23:00-07:00 KST
      sl(3, "2026-12-01T13:00:00Z", "2026-12-01T14:30:00Z"), // 22:00-23:30
      sl(2, "2026-12-01T14:30:00Z", "2026-12-01T16:00:00Z"), // awake 23:30-01:00
      sl(4, "2026-12-01T16:00:00Z", "2026-12-01T22:00:00Z"), // 01:00-07:00
    ],
  }, ACTIVITY);
  assert.deepEqual(buildPayload(n).days, [{ date: "2026-12-01", sleep_hours: 8 }, { date: "2026-12-02", sleep_hours: 7.5 }]);
});

test("sleep day: an afternoon nap stays on its day; a lone 'in bed' can't move it", () => {
  const n = fromHealthKit({
    sleepSamples: [
      sl(3, "2026-12-01T05:00:00Z", "2026-12-01T06:00:00Z"), // nap 14:00-15:00 KST 12-01
      sl(0, "2026-12-01T12:30:00Z", "2026-12-01T13:20:00Z"), // in bed 21:30-22:20, no asleep overlap
      sl(3, "2026-12-01T14:00:00Z", "2026-12-01T22:00:00Z"), // night 23:00-07:00
    ],
  }, ACTIVITY);
  // stages exist for 12-02, so its lone in-bed sample is not counted
  assert.deepEqual(buildPayload(n).days, [{ date: "2026-12-01", sleep_hours: 1 }, { date: "2026-12-02", sleep_hours: 8 }]);
});

test("steps: statistics before the sync window are dropped (they would overwrite a full day with a sliver)", () => {
  const n = fromHealthKit({
    stepStats: [
      { startDate: d("2026-11-29T15:00:00Z"), sumQuantity: { unit: "count", quantity: 30 } }, // 11-30 KST: day before the window
      { startDate: d("2026-11-30T15:00:00Z"), sumQuantity: { unit: "count", quantity: 9000 } },
    ],
  }, ACTIVITY, d("2026-11-30T15:00:00Z"));
  assert.deepEqual(n.steps, [{ date: "2026-12-01", count: 9000 }]);
});

test("steps: a statistic without startDate is skipped instead of failing the whole sync", () => {
  const n = fromHealthKit({ stepStats: [{ sumQuantity: { unit: "count", quantity: 10 } }] }, ACTIVITY);
  assert.deepEqual(n.steps, []);
});

test("workouts: HealthKit totals become km and kcal; missing or unknown units are left out", () => {
  const base = { workoutActivityType: 37, startDate: d("2026-12-02T10:00:00Z"), endDate: d("2026-12-02T10:30:00Z") };
  const n = fromHealthKit({
    workouts: [
      { ...base, uuid: "A1", totalDistance: { unit: "meters", quantity: 5012 }, totalEnergyBurned: { unit: "kcal", quantity: 312.4 } },
      { ...base, uuid: "A2" },
      { ...base, uuid: "A3", totalDistance: { unit: "mi", quantity: 3 }, totalEnergyBurned: { unit: "kJ", quantity: 900 } },
    ],
  }, ACTIVITY);
  assert.deepEqual(n.workouts.map((w) => [w.id, w.distance_km, w.energy_kcal]), [["A1", 5.012, 312.4], ["A2", undefined, undefined], ["A3", undefined, undefined]]);
  const v = validateIngest(buildPayload(n));
  assert.equal(v.ok, true, v.error);
  assert.deepEqual([v.value.workouts[0].distance_km, v.value.workouts[0].energy_kcal], [5.01, 312.4]);
});
