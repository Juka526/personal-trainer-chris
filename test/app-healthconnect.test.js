process.env.TZ = "Asia/Seoul";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canSync, hasBackground, parseAsked, TYPES, toRequest, workoutTotals } from "../app/src/healthconnect-map.js";
import { buildPayload } from "../app/src/payload.js";
import { validateIngest } from "../src/lib/validate.js";

// #55: Galaxy workouts reached the server with no distance or calories; the app read only the session itself.
const g = (recordType) => ({ accessType: "read", recordType });
const kcal = (n) => ({ inKilocalories: n, inCalories: n * 1000 });

test("permissions: new read types are asked once, even from a user who granted the old ones", () => {
  const oldGrant = ["Steps", "SleepSession", "Weight", "ExerciseSession"].map(g);
  const NEW = ["Distance", "ActiveCaloriesBurned", "TotalCaloriesBurned", "HeartRate", "BackgroundAccessPermission"];
  // a user from the first build: grants but nothing recorded -> only the new types
  assert.deepEqual(toRequest(oldGrant, null), NEW);
  // the first build's types they declined then are not offered again
  assert.deepEqual(toRequest([g("Steps")], null), NEW);
  // asked before and declined: not asked again on every sync
  assert.deepEqual(toRequest(oldGrant, TYPES), []);
  // a fresh install asks everything once
  assert.deepEqual(toRequest([], null), TYPES);
  assert.deepEqual(toRequest(TYPES.map(g), null), []);
});

test("workout totals: active calories first (iOS sends active energy too), total as fallback; km from distance", () => {
  const origin = [{ packageName: "com.sec.android.app.shealth" }];
  assert.deepEqual(
    workoutTotals({
      distance: { DISTANCE: { inKilometers: 5.012, inMeters: 5012 }, dataOrigins: origin },
      active: { ACTIVE_CALORIES_TOTAL: kcal(312.4), dataOrigins: origin },
      total: { ENERGY_TOTAL: kcal(400), dataOrigins: origin },
    }),
    { distance_km: 5.012, energy_kcal: 312.4 },
  );
  assert.deepEqual(workoutTotals({ total: { ENERGY_TOTAL: kcal(400), dataOrigins: origin } }), { energy_kcal: 400 });
});

test("workout totals: a result no app wrote (no data origins) or a 0 distance is left out, not sent as 0", () => {
  assert.deepEqual(
    workoutTotals({
      distance: { DISTANCE: { inKilometers: 0 }, dataOrigins: [{ packageName: "x" }] },
      active: { ACTIVE_CALORIES_TOTAL: kcal(0), dataOrigins: [] },
      total: { ENERGY_TOTAL: kcal(95) }, // derived by Health Connect, no app wrote it
    }),
    {},
  );
  assert.deepEqual(workoutTotals({}), {});
});

test("a Galaxy workout with totals passes the server validator", () => {
  const t = workoutTotals({ distance: { DISTANCE: { inKilometers: 3.27 }, dataOrigins: [{}] }, active: { ACTIVE_CALORIES_TOTAL: kcal(124), dataOrigins: [{}] } });
  const body = buildPayload({ workouts: [{ id: "hc-1", type: "BIKING", start: "2026-12-04T10:00:00Z", end: "2026-12-04T10:18:00Z", ...t }] });
  const v = validateIngest(body);
  assert.equal(v.ok, true, v.error);
  assert.deepEqual([v.value.workouts[0].distance_km, v.value.workouts[0].energy_kcal], [3.27, 124]);
});

// #114: background reads (auto-sync) need Health Connect's extra permission, asked once like any new type.
test("permissions: background access is asked once from users of earlier builds, and isn't needed to sync", () => {
  const before114 = ["Steps", "SleepSession", "Weight", "ExerciseSession", "Distance", "ActiveCaloriesBurned", "TotalCaloriesBurned"];
  assert.deepEqual(toRequest(before114.map(g), before114), ["HeartRate", "BackgroundAccessPermission"]);
  assert.deepEqual(toRequest(before114.map(g), TYPES), []); // declined it: not asked on every sync
  assert.equal(canSync([g("Steps")]), true);
  assert.equal(hasBackground([g("Steps")]), false);
  assert.equal(hasBackground([g("Steps"), g("BackgroundAccessPermission")]), true);
});

// Review of 0bfcb95: only the background permission left (data reads revoked) must still bring the screen back.
test("permissions: with no data read granted, everything not granted is asked again", () => {
  const onlyBackground = [g("BackgroundAccessPermission")];
  assert.equal(canSync(onlyBackground), false);
  assert.deepEqual(toRequest(onlyBackground, TYPES), TYPES.filter((t) => t !== "BackgroundAccessPermission"));
});

// Review of 0bfcb95: a failed aggregate is not "no data". Falling back to total calories (basal included) would
// replace the saved active calories on every automatic resend, which the server's COALESCE can't stop.
test("workout totals: when the active-calories read failed, no calories are sent at all", () => {
  const origin = [{ packageName: "x" }];
  assert.deepEqual(workoutTotals({ active: "failed", total: { ENERGY_TOTAL: kcal(400), dataOrigins: origin } }), {});
  assert.deepEqual(workoutTotals({ distance: "failed", active: { ACTIVE_CALORIES_TOTAL: kcal(120), dataOrigins: origin } }), { energy_kcal: 120 });
  // active read fine but empty: total is still the fallback
  assert.deepEqual(workoutTotals({ active: undefined, total: { ENERGY_TOTAL: kcal(400), dataOrigins: origin } }), { energy_kcal: 400 });
});

// Review of 6d6706c
test("permissions: with nothing granted the screen comes back on the next sync (back button / deny all)", () => {
  assert.deepEqual(toRequest([], TYPES), TYPES);
});

test("a broken stored list counts as nothing recorded, so a sync never throws on it", () => {
  for (const raw of [null, "", "{", "\"Steps\"", "{\"a\":1}"]) assert.equal(parseAsked(raw), null, String(raw));
  assert.deepEqual(parseAsked('["Steps","Distance"]'), ["Steps", "Distance"]);
});

test("syncing needs one of the four core types; distance or calories alone is not enough", () => {
  assert.equal(canSync([g("TotalCaloriesBurned"), g("Distance")]), false);
  assert.equal(canSync([g("Weight")]), true);
  assert.equal(canSync([{ accessType: "write", recordType: "Steps" }]), false);
});

test("app.json declares exactly the read permissions the app asks for", () => {
  const app = JSON.parse(readFileSync(new URL("../app/app.json", import.meta.url), "utf8"));
  const snake = (t) => t.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase();
  const want = TYPES.map((t) => `android.permission.health.READ_${{ SleepSession: "SLEEP", ExerciseSession: "EXERCISE", BackgroundAccessPermission: "HEALTH_DATA_IN_BACKGROUND" }[t] ?? snake(t)}`);
  assert.deepEqual([...app.expo.android.permissions].sort(), want.sort());
});

test("#125: users who were offered the earlier types get heart rate offered once", () => {
  const g = (recordType) => ({ accessType: "read", recordType });
  const before125 = TYPES.filter((t) => t !== "HeartRate");
  assert.deepEqual(toRequest(before125.map(g), before125), ["HeartRate"]);
  assert.deepEqual(toRequest(before125.map(g), TYPES), []); // declined it: not asked on every sync
});
