import { test } from "node:test";
import assert from "node:assert/strict";
import { bucketize, hrToSend, nextSaved, parseSaved, hrBody, HR_PER_RUN, HR_APP_LIMITS } from "../app/src/heart.js";
import { validateWorkoutHr, HR_LIMITS, MAX_INGEST_CHARS } from "../src/lib/validate.js";

// #125 stage 2: the app turns the platform's heart-rate samples of each synced workout into the
// /ingest/workout-hr body. Samples: [{time, bpm}] (HealthKit quantity samples / Health Connect HeartRate samples).
const t0 = "2026-12-08T10:00:00.000Z";
const at = (sec) => new Date(Date.parse(t0) + sec * 1000).toISOString();

test("bucketize: 15 s averages from the start, null for empty buckets, out-of-range samples dropped", () => {
  const out = bucketize([{ time: at(0), bpm: 100 }, { time: at(10), bpm: 110 }, { time: at(31), bpm: 130 }, { time: at(40), bpm: 300 }, { time: at(-5), bpm: 90 }], t0, at(60));
  assert.deepEqual(out, { bucket_sec: 15, bpm: [105, null, 130, null] });
  assert.equal(bucketize([], t0, at(60)), null);
  assert.equal(bucketize([{ time: at(5), bpm: 400 }], t0, at(60)), null);
});

test("bucketize: long workouts widen the bucket (multiples of 15 s) so there are at most 600", () => {
  const eightHours = 8 * 3600;
  const out = bucketize([{ time: at(0), bpm: 100 }, { time: at(eightHours - 1), bpm: 120 }], t0, at(eightHours));
  assert.equal(out.bucket_sec, 60);
  assert.equal(out.bpm.length, 480);
  assert.equal(out.bpm.at(-1), 120);
  const day = bucketize([{ time: at(0), bpm: 100 }], t0, at(30 * 3600)); // longer than the server's 900 s bucket allows
  assert.ok(day.bucket_sec <= HR_LIMITS.bucket_sec[1] && day.bpm.length <= HR_LIMITS.buckets);
});

test("hrToSend: synced workouts not saved yet, newest first, capped per run", () => {
  const ws = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ external_id: `w${i}`, start_at: at(i * 3600), end_at: at(i * 3600 + 1800) }));
  assert.deepEqual(hrToSend(ws, ["w7"], 3).map((w) => w.external_id), ["w6", "w5", "w4"]);
  assert.deepEqual(HR_PER_RUN, { manual: 20, observer: 5, periodic: 10 });
  assert.deepEqual(hrToSend(undefined, [], 3), []);
});

test("nextSaved / parseSaved: keeps the newest 300 ids, ignores junk", () => {
  assert.deepEqual(nextSaved(["a", "b"], ["b", "c"]), ["a", "b", "c"]);
  const many = Array.from({ length: 310 }, (_, i) => `w${i}`);
  const kept = nextSaved(many, ["new"]);
  assert.equal(kept.length, 300);
  assert.equal(kept.at(-1), "new");
  assert.deepEqual(parseSaved("not json"), []);
  assert.deepEqual(parseSaved('["a", 3]'), []);
  assert.deepEqual(parseSaved('["a"]'), ["a"]);
});

test("hrBody: what the server's validator accepts, and a full request fits under the size cap", () => {
  const long = bucketize(Array.from({ length: 600 }, (_, i) => ({ time: at(i * 15), bpm: 199 })), t0, at(9000));
  const body = hrBody(Array.from({ length: 20 }, (_, i) => ({ external_id: `HK-${"x".repeat(90)}-${i}`, ...long })));
  assert.equal(validateWorkoutHr(body).ok, true);
  assert.ok(JSON.stringify(body).length < MAX_INGEST_CHARS);
});

test("the app's copy of the limits matches the server's", () => {
  assert.deepEqual(HR_APP_LIMITS, { buckets: HR_LIMITS.buckets, bucket_max: HR_LIMITS.bucket_sec[1], bpm: HR_LIMITS.bpm });
  assert.equal(HR_PER_RUN.manual, HR_LIMITS.workouts);
});
