process.env.TZ = "Asia/Seoul"; // the app runs in the phone's zone; dates must follow it, not UTC
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPayload, LIMITS } from "../app/src/payload.js";
import { validateIngest, HEALTH_RANGES, WORKOUT_MAX_CHARS, WORKOUT_RANGES, MAX_WORKOUTS } from "../src/lib/validate.js";

// #45/#19: the app turns normalized health reads (same shape from Health Connect and HealthKit) into one
// /ingest/health body. Whatever it builds must pass the server's own validator, or the whole sync is refused.
const accepted = (body) => {
  const v = validateIngest(body);
  assert.equal(v.ok, true, v.error);
  return v.value;
};

test("merges steps, sleep and weight by local date, oldest first", () => {
  const body = buildPayload({
    steps: [{ date: "2026-12-02", count: 8123 }, { date: "2026-12-01", count: 10500.4 }],
    // 23:30 KST 12-01 to 07:00 KST 12-02 is one night, counted on the date you wake up
    sleep: [{ start: "2026-12-01T14:30:00Z", end: "2026-12-01T22:00:00Z" }, { start: "2026-12-02T04:00:00Z", end: "2026-12-02T04:30:00Z" }],
    // 08:00 and 21:00 KST on 12-02: the later one wins; 00:30 KST 12-03 is already the next day
    weights: [{ time: "2026-12-02T12:00:00Z", kg: 82.04 }, { time: "2026-12-01T23:00:00Z", kg: 82.6 }, { time: "2026-12-02T15:30:00Z", kg: 81.9 }],
  });
  assert.deepEqual(body, {
    days: [
      { date: "2026-12-01", steps: 10500 },
      { date: "2026-12-02", steps: 8123, sleep_hours: 8, weight_kg: 82.04, weight_date: "2026-12-02" },
      { date: "2026-12-03", weight_kg: 81.9, weight_date: "2026-12-03" },
    ],
  });
  accepted(body);
});

test("values the server would refuse are dropped, not sent: one bad record must not fail the whole sync", () => {
  const body = buildPayload({
    steps: [{ date: "2026-12-01", count: 250000 }, { date: "2026-12-02", count: 0 }],
    sleep: [{ start: "2026-11-30T00:00:00Z", end: "2026-12-01T01:00:00Z" }], // 25h: a broken record
    weights: [{ time: "2026-12-01T00:00:00Z", kg: 5 }, { time: "2026-12-02T00:00:00Z", kg: 70 }],
  });
  assert.deepEqual(body.days, [
    { date: "2026-12-02", steps: 0, weight_kg: 70, weight_date: "2026-12-02" },
  ]);
  accepted(body);
});

test("workouts keep the record id so re-syncing updates instead of duplicating", () => {
  const body = buildPayload({
    workouts: [
      { id: "hc-1", type: "RUNNING", start: "2026-12-02T21:00:00Z", end: "2026-12-02T21:40:00Z", source: "com.sec.android.app.shealth" },
      { id: "hc-2", type: "WALKING", start: "2026-12-02T10:00:00Z", end: "2026-12-02T09:00:00Z" },
      { id: "", type: "YOGA", start: "2026-12-02T10:00:00Z", end: "2026-12-02T11:00:00Z" },
      { id: "hc-3", type: "X".repeat(80), start: "2026-12-02T10:00:00Z", end: "2026-12-02T11:00:00Z", source: "s".repeat(100) },
    ],
  });
  assert.equal(body.days, undefined);
  assert.deepEqual(body.workouts.map((w) => [w.external_id, w.type.length, w.source_app?.length]), [["hc-1", 7, 27], ["hc-3", 50, 60]]);
  assert.deepEqual(accepted(body).workouts[0], {
    external_id: "hc-1", type: "running", start_at: "2026-12-02T21:00:00.000Z", end_at: "2026-12-02T21:40:00.000Z", source_app: "com.sec.android.app.shealth",
  });
});

test("nothing to send is null", () => {
  assert.equal(buildPayload({}), null);
  assert.equal(buildPayload({ steps: [{ date: "2026-12-01", count: -1 }] }), null);
});

// Review of add18aa
test("the same night written by two apps counts once (overlaps are merged per wake date)", () => {
  const night = { start: "2026-12-01T14:30:00Z", end: "2026-12-01T22:00:00Z" }; // 23:30-07:00 KST
  const body = buildPayload({
    sleep: [night, { ...night }, { start: "2026-12-01T21:00:00Z", end: "2026-12-01T23:00:00Z" }, { start: "2026-12-02T04:00:00Z", end: "2026-12-02T04:30:00Z" }],
  });
  // 23:30-08:00 merged (8.5h) + a 13:00 nap (0.5h)
  assert.deepEqual(body.days, [{ date: "2026-12-02", sleep_hours: 9 }]);
});

test(`at most ${MAX_WORKOUTS} workouts, newest kept, so the server never refuses the whole sync`, () => {
  const workouts = Array.from({ length: MAX_WORKOUTS + 5 }, (_, i) => ({
    id: `w${i}`, type: "WALKING", start: new Date(Date.UTC(2026, 10, 1) + i * 3600000).toISOString(), end: new Date(Date.UTC(2026, 10, 1) + i * 3600000 + 600000).toISOString(),
  }));
  const body = buildPayload({ workouts: workouts.reverse() });
  assert.equal(body.workouts.length, MAX_WORKOUTS);
  assert.ok(!body.workouts.some((w) => ["w0", "w4"].includes(w.external_id)));
  assert.ok(body.workouts.some((w) => w.external_id === `w${MAX_WORKOUTS + 4}`));
  accepted(body);
});

test("the app's limits are the server's (src/lib/validate.js stays the single source)", () => {
  assert.deepEqual(LIMITS, { ranges: HEALTH_RANGES, chars: WORKOUT_MAX_CHARS, workoutRanges: WORKOUT_RANGES, maxWorkouts: MAX_WORKOUTS });
});

// iOS sync on 2026-12-04 stored 16 workouts with no distance or calories: the app never sent them.
test("workouts carry distance and calories; an out-of-range value drops only that field", () => {
  const w = (id, extra) => ({ id, type: "running", start: "2026-12-02T10:00:00Z", end: "2026-12-02T10:30:00Z", ...extra });
  const body = buildPayload({
    workouts: [
      w("a", { distance_km: 5.0123, energy_kcal: 312.456 }),
      w("b", { distance_km: -1, energy_kcal: 99999 }),
      w("c", { distance_km: Number.NaN }),
    ],
  });
  const got = Object.fromEntries(accepted(body).workouts.map((x) => [x.external_id, [x.distance_km, x.energy_kcal]]));
  assert.deepEqual(got, { a: [5.01, 312.46], b: [undefined, undefined], c: [undefined, undefined] });
  assert.ok(!("distance_km" in body.workouts.find((x) => x.external_id === "b")));
});
