import { test } from "node:test";
import assert from "node:assert/strict";
import { planUuid, toNativePlan, ackBody, errorCode } from "../app/src/watch.js";
import { validateWatchWorkout, validateWatchAck, seoulDate } from "../src/lib/validate.js";

// #64: the app turns a pending server workout into the flat shape the Swift module maps 1:1 onto WorkoutKit.
const NOW = new Date("2026-12-04T03:00:00Z");
const server = (over = {}) => {
  const v = validateWatchWorkout({
    sport: "running", title: "400m 인터벌", date: seoulDate(new Date(NOW.getTime() + 86400000)), time: "06:30",
    warmup: { goal: { type: "time", seconds: 600 } },
    blocks: [{ repeat: 5, steps: [
      { purpose: "work", goal: { type: "distance", meters: 400 }, alert: { type: "pace", min_sec_per_km: 250, max_sec_per_km: 300 } },
      { purpose: "recovery", goal: { type: "time", seconds: 90 }, alert: { type: "heart_rate_zone", zone: 2 } },
    ] }],
    cooldown: {},
    ...over,
  }, NOW);
  assert.equal(v.ok, true, v.error);
  return { id: 42, ...v.value };
};

test("planUuid: valid v4-shaped UUID, deterministic, different per id", () => {
  const re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert.match(planUuid(42), re);
  assert.equal(planUuid(42), planUuid(42));
  assert.notEqual(planUuid(42), planUuid(43));
  assert.match(planUuid(2 ** 48 - 1), re);
  for (const bad of [0, -1, 1.5, 2 ** 48, "7"]) assert.throws(() => planUuid(bad), /invalid_id/);
});

test("toNativePlan: full interval workout", () => {
  const p = toNativePlan(server());
  assert.deepEqual(p, {
    id: 42, uuid: planUuid(42), sport: "running", location: "outdoor", title: "400m 인터벌",
    year: 2026, month: 12, day: 5, hour: 6, minute: 30,
    warmup: { goal: { type: "time", value: 600 } },
    blocks: [{ iterations: 5, steps: [
      // pace 4:10-5:00 /km -> 3.3333-4 m/s (slower pace is the lower speed)
      { purpose: "work", goal: { type: "distance", value: 400 }, alert: { type: "speed", min: 3.3333, max: 4 } },
      { purpose: "recovery", goal: { type: "time", value: 90 }, alert: { type: "heart_rate_zone", zone: 2 } },
    ] }],
    cooldown: { goal: { type: "open" } },
  });
});

test("toNativePlan: no time -> no hour/minute; other alerts map to min/max", () => {
  const p = toNativePlan(server({ time: undefined, warmup: undefined, cooldown: undefined, blocks: [{ steps: [
    { purpose: "work", alert: { type: "heart_rate", min_bpm: 140, max_bpm: 155 } },
    { purpose: "work", alert: { type: "power", min_watts: 200, max_watts: 250 } },
    { purpose: "recovery", alert: { type: "cadence", min_rpm: 85, max_rpm: 95 } },
  ] }] }));
  assert.equal(p.hour, undefined);
  assert.equal(p.minute, undefined);
  assert.equal(p.warmup, undefined);
  assert.equal(p.cooldown, undefined);
  assert.deepEqual(p.blocks[0].steps.map((s) => s.alert), [
    { type: "heart_rate", min: 140, max: 155 }, { type: "power", min: 200, max: 250 }, { type: "cadence", min: 85, max: 95 },
  ]);
  assert.deepEqual(p.blocks[0].steps[0].goal, { type: "open" });
});

test("ackBody: native results -> a body the server accepts", () => {
  const body = ackBody([{ id: 1, ok: true }, { id: 2, ok: false, error: "unsupported_alert" }, { id: 3, ok: false }]);
  assert.deepEqual(body, { results: [{ id: 1, ok: true }, { id: 2, ok: false, error: "unsupported_alert" }, { id: 3, ok: false, error: "unknown" }] });
  assert.equal(validateWatchAck(body).ok, true);
  assert.equal(ackBody([]), null);
});

test("ackBody: errors become short codes the server accepts; watch_full stays pending (not acked) to retry later", () => {
  const long = "The operation couldn\u2019t be completed. (WorkoutKit.WorkoutSchedulerError error 3.)\n" + "x".repeat(200);
  const body = ackBody([{ id: 1, ok: false, error: long }, { id: 2, ok: false, error: "Unsupported Alert" }, { id: 3, ok: false, error: "watch_full" }, { id: 4, ok: true }]);
  assert.deepEqual(body.results.map((r) => r.id), [1, 2, 4]);
  for (const r of body.results.filter((x) => !x.ok)) assert.match(r.error, /^[a-z0-9_]{1,40}$/);
  assert.equal(body.results[1].error, "unsupported_alert");
  assert.equal(validateWatchAck(body).ok, true);
  assert.equal(ackBody([{ id: 3, ok: false, error: "watch_full" }]), null);
});

test("ackBody: canceled ids (removed from the watch) go in canceled, alone or with results", () => {
  assert.deepEqual(ackBody([], [7, 8]), { canceled: [7, 8] });
  assert.deepEqual(ackBody([{ id: 1, ok: true }], [7]), { results: [{ id: 1, ok: true }], canceled: [7] });
  assert.equal(validateWatchAck(ackBody([], [7])).ok, true);
  assert.equal(ackBody([], []), null);
});

// Minor 7: the app's error code length must fit the server's ack limit (the app can't import server code).
test("errorCode length fits the server's ack error limit", async () => {
  const { ERROR_CODE_MAX } = await import("../app/src/watch.js");
  const { WATCH_ACK_ERROR_MAX } = await import("../src/lib/validate.js");
  assert.ok(ERROR_CODE_MAX <= WATCH_ACK_ERROR_MAX);
  assert.equal(errorCode("x".repeat(500)).length, ERROR_CODE_MAX);
});

// Minor 3: on a phone that can't schedule, nothing can be on the watch, so canceled ids are acked as removed.
test("unsupportedAck: cancels are acked as removed; pending workouts are left alone", async () => {
  const { unsupportedAck } = await import("../app/src/watch.js");
  assert.deepEqual(unsupportedAck([3, 4]), { canceled: [3, 4] });
  assert.equal(unsupportedAck([]), null);
  assert.equal(validateWatchAck(unsupportedAck([3])).ok, true);
});
