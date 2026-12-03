process.env.TZ = "Asia/Seoul";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromHealthKit } from "../app/src/healthkit-map.js";
import { buildPayload } from "../app/src/payload.js";
import { validateIngest } from "../src/lib/validate.js";

// #19: raw HealthKit results (Date objects, numeric enums) -> the normalized shape payload.js takes.
const ACTIVITY = { 37: "running", 52: "walking" }; // WorkoutActivityType value -> name, as the library's enum maps it
const d = (s) => new Date(s);

test("steps: one daily statistic per local date; days without a sum are skipped (not a fake 0)", () => {
  const n = fromHealthKit({
    stepStats: [
      { startDate: d("2026-12-01T15:00:00Z"), sumQuantity: { unit: "count", quantity: 9000.6 } }, // 00:00 KST 12-02
      { startDate: d("2026-12-02T15:00:00Z") },
    ],
  }, ACTIVITY);
  assert.deepEqual(n.steps, [{ date: "2026-12-02", count: 9000.6 }]);
});

test("sleep: only asleep stages count; in bed (0) and awake (2) are left out", () => {
  const s = (value, a, b) => ({ value, startDate: d(a), endDate: d(b) });
  const n = fromHealthKit({
    sleepSamples: [
      s(0, "2026-12-01T14:00:00Z", "2026-12-01T22:30:00Z"), // in bed 23:00-07:30
      s(3, "2026-12-01T14:30:00Z", "2026-12-01T18:00:00Z"), // core
      s(2, "2026-12-01T18:00:00Z", "2026-12-01T18:30:00Z"), // awake
      s(5, "2026-12-01T18:30:00Z", "2026-12-01T22:00:00Z"), // REM
      s(1, "2026-12-01T14:30:00Z", "2026-12-01T22:00:00Z"), // iPhone's unspecified asleep, same night
    ],
  }, ACTIVITY);
  assert.equal(n.sleep.length, 3);
  const body = buildPayload(n);
  assert.deepEqual(body.days, [{ date: "2026-12-02", sleep_hours: 7.5 }]); // merged, awake gap filled by the iPhone sample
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
