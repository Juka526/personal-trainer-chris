import { test } from "node:test";
import assert from "node:assert/strict";
import { bucketize, hrToSend, nextHrState, parseHrState, hrBody, isSettled, hrBudgetMs, hrSkip, hrConsentFrom, HR_MANUAL_MS, HR_PER_RUN, HR_APP_LIMITS } from "../app/src/heart.js";
import { RUN_LIMITS_MS } from "../app/src/autosync.js";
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

const ws = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ external_id: `w${i}`, start_at: at(i * 3600), end_at: at(i * 3600 + 1800) }));
const st = (saved = [], empty = [], noConsent = false) => ({ saved, empty, noConsent });

test("hrToSend: synced workouts not saved yet, newest first, capped per run", () => {
  assert.deepEqual(hrToSend(ws, st(["w7"]), 3).map((w) => w.external_id), ["w6", "w5", "w4"]);
  assert.deepEqual(HR_PER_RUN, { manual: 20, observer: 5, periodic: 10 });
  assert.deepEqual(hrToSend(undefined, st(), 3), []);
});

test("hrToSend: workouts that had no samples go last, so a short run still reaches older watch workouts (review)", () => {
  // the 5 newest were recorded without a watch; w2 (older) has heart rate
  assert.deepEqual(hrToSend(ws, st([], ["w7", "w6", "w5", "w4", "w3"]), 5).map((w) => w.external_id), ["w2", "w1", "w7", "w6", "w5"]);
});

test("nextHrState / parseHrState: saved and empty ids, newest 300 each, a saved id leaves empty, junk ignored", () => {
  assert.deepEqual(nextHrState(st(["a"], ["b", "c"]), { saved: ["b"], empty: ["d"] }), st(["a", "b"], ["c", "d"]));
  const many = Array.from({ length: 310 }, (_, i) => `w${i}`);
  const kept = nextHrState(st(many), { saved: ["new"] }).saved;
  assert.equal(kept.length, 300);
  assert.equal(kept.at(-1), "new");
  assert.deepEqual(parseHrState("not json"), st());
  assert.deepEqual(parseHrState('{"saved": ["a", 3], "empty": ["b"]}'), st([], ["b"]));
  assert.deepEqual(parseHrState('{"saved": ["a"]}'), st(["a"]));
});

test("isSettled: mostly filled, or ended over 6 h ago; a half-synced fresh workout is read again (review)", () => {
  const now = Date.parse(at(3600));
  const half = { bucket_sec: 15, bpm: [100, null, 110, null] };
  const full = { bucket_sec: 15, bpm: [100, 105, 110, null, 120] };
  assert.equal(isSettled(half, at(1800), now), false);
  assert.equal(isSettled(full, at(1800), now), true);
  assert.equal(isSettled(half, at(1800), now + 7 * 3600000), true);
});

test("hrBudgetMs: what is left of an automatic run's limit, minus a margin; no limit for the button (review)", () => {
  assert.equal(hrBudgetMs("observer", 8000), RUN_LIMITS_MS.observer - 8000 - 3000);
  assert.equal(hrBudgetMs("manual", 999999), HR_MANUAL_MS); // finite, so a stuck read can't hang the button (review)
});

test("hrBody: what the server's validator accepts, and a full request fits under the size cap", () => {
  const long = bucketize(Array.from({ length: 600 }, (_, i) => ({ time: at(i * 15), bpm: 199 })), t0, at(9000));
  const body = hrBody(Array.from({ length: 20 }, (_, i) => ({ external_id: `HK-${"x".repeat(90)}-${i}`, ...long })));
  assert.equal(validateWorkoutHr(body).ok, true);
  assert.ok(JSON.stringify(body).length < MAX_INGEST_CHARS);
});

test("the app's copy of the limits matches the server's", () => {
  assert.deepEqual(HR_APP_LIMITS, { buckets: HR_LIMITS.buckets, bucket_min: HR_LIMITS.bucket_sec[0], bucket_max: HR_LIMITS.bucket_sec[1], bpm: HR_LIMITS.bpm });
  assert.equal(HR_PER_RUN.manual, HR_LIMITS.workouts);
});

test("bucketize: HealthKit's Date objects (with milliseconds) land in the right bucket; a bad time is skipped (review)", () => {
  const d = (sec) => new Date(Date.parse(t0) + sec * 1000 + 500);
  assert.deepEqual(bucketize([{ time: d(14), bpm: 100 }, { time: d(15), bpm: 120 }, { time: "nonsense", bpm: 90 }], new Date(t0), d(29)), { bucket_sec: 15, bpm: [100, 120] });
});

test("nextHrState: an id that had samples this run leaves `empty` even before it settles (review of d0e0af5)", () => {
  assert.deepEqual(nextHrState(st([], ["a", "b"]), { read: ["a"] }), st([], ["b"]));
});

test("hrSkip / hrConsentFrom: once refused, automatic runs skip; the button checks again (review of d0e0af5)", () => {
  assert.equal(hrConsentFrom(403, "heart_rate_consent_required"), false);
  assert.equal(hrConsentFrom(400, "invalid_workouts"), true);
  assert.equal(hrConsentFrom(403, "health_consent_required"), null);
  assert.equal(hrConsentFrom(500), null);
  const refused = nextHrState(st(), { noConsent: true });
  assert.equal(refused.noConsent, true);
  assert.equal(hrSkip("observer", refused), true);
  assert.equal(hrSkip("periodic", refused), true);
  assert.equal(hrSkip("manual", refused), false);
  assert.equal(nextHrState(refused, { saved: ["x"] }).noConsent, true); // kept until a check says otherwise
  assert.equal(nextHrState(refused, { noConsent: false }).noConsent, false);
  assert.equal(parseHrState('{"saved":[],"empty":[],"noConsent":true}').noConsent, true);
});
