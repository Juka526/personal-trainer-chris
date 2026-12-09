import { test } from "node:test";
import assert from "node:assert/strict";
import { planUuid, toNativePlan, ackBody, errorCode, ERROR_CODE_MAX, watchRunner } from "../app/src/watch.js";
import { validateWatchWorkout, validateWatchAck, seoulDate, WATCH_ACK_ERROR_MAX } from "../src/lib/validate.js";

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

// Review of 1404b2e: the app's error code length must fit the server's ack limit (the app can't import server code).
test("errorCode length fits the server's ack error limit", () => {
  assert.ok(ERROR_CODE_MAX <= WATCH_ACK_ERROR_MAX);
  assert.equal(errorCode("x".repeat(500)).length, ERROR_CODE_MAX);
});

// Review of 6d6c9f7: a run must use the token generation read with the token, and an overlapping run of the
// current generation waits for the busy one instead of being dropped.
const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };

test("watchRunner: a run with a token read before reset never starts and never shows", async () => {
  const calls = [], shown = [];
  const w = watchRunner(async (t) => { calls.push(t); return `ok ${t}`; }, (l) => shown.push(l));
  const g = w.gen(); // sync() read the old token...
  w.reset(); // ...then the user forgot it and saved a new one
  await w.run("old", g);
  assert.deepEqual(calls, []);
  assert.deepEqual(shown, [""]);
});

test("watchRunner: an old-token run in flight at reset does not show its (401) result", async () => {
  const shown = [], d = deferred();
  const w = watchRunner(() => d.p, (l) => shown.push(l));
  const run = w.run("old", w.gen());
  w.reset();
  d.resolve("401 old");
  await run;
  assert.deepEqual(shown, [""]);
});

test("watchRunner: a new-token run waits for the old one to really finish, then runs once", async () => {
  const calls = [], shown = [], first = deferred();
  const w = watchRunner(async (t) => { calls.push(t); if (t === "old") return first.p; return `ok ${t}`; }, (l) => shown.push(l));
  w.run("old", w.gen());
  w.reset();
  const g = w.gen();
  const a = w.run("new", g), b = w.run("new", g); // same generation: one queued run, both wait for it
  let settled = false;
  a.then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);
  first.resolve("401 old");
  await Promise.all([a, b]);
  assert.deepEqual(calls, ["old", "new"]);
  assert.deepEqual(shown, ["", "ok new"]);
});

// Review of e57ea34: launch and "지금 동기화" with the same token share one run, so the second GET (nothing left to
// do) can't wipe the first run's "예약했습니다" line.
test("watchRunner: same-token runs share the one in flight", async () => {
  const shown = [], d = deferred();
  let n = 0;
  const w = watchRunner(() => { n += 1; return d.p; }, (l) => shown.push(l));
  const g = w.gen();
  const a = w.run("t", g), b = w.run("t", g);
  d.resolve("워치에 운동 1개를 예약했습니다.");
  await Promise.all([a, b]);
  assert.equal(n, 1);
  assert.deepEqual(shown, ["워치에 운동 1개를 예약했습니다."]);
});

test("watchRunner: a thrown sync shows a failure line", async () => {
  const shown = [];
  const w = watchRunner(async () => { throw new Error("boom"); }, (l) => shown.push(l));
  await w.run("t", w.gen());
  assert.deepEqual(shown, ["워치 예약 실패: boom"]);
});

test("watchRunner: a quiet re-check keeps the line it found nothing new for", async () => {
  const shown = [];
  const answers = ["워치에 운동 1개를 예약했습니다", ""];
  const w = watchRunner(async () => answers.shift(), (l) => shown.push(l));
  await w.run("t", w.gen());
  await w.run("t", w.gen(), { quiet: true }); // nothing to do: no wipe
  assert.deepEqual(shown, ["워치에 운동 1개를 예약했습니다"]);
});

test("watchRunner: a quiet re-check still shows something new, and a thrown error", async () => {
  const shown = [];
  let n = 0;
  const w = watchRunner(async () => { n += 1; if (n === 2) throw new Error("schedule failed"); return "워치에 운동 2개를 예약했습니다"; }, (l) => shown.push(l));
  await w.run("t", w.gen(), { quiet: true });
  await w.run("t", w.gen(), { quiet: true });
  assert.deepEqual(shown, ["워치에 운동 2개를 예약했습니다", "워치 예약 실패: schedule failed"]);
});

test("watchRunner: sync gets a reader for quiet, so a press that joins later turns it off", async () => {
  const seen = [];
  const w = watchRunner(async (t, quiet) => { seen.push(quiet()); return ""; }, () => {});
  await w.run("t", w.gen(), { quiet: true });
  await w.run("t", w.gen());
  assert.deepEqual(seen, [true, false]);
  // the joined case, shaped like syncWatch's catch: a quiet offline check returns null, a press gets its failure line
  let release;
  const gate = new Promise((r) => { release = r; });
  const shown = [];
  const w2 = watchRunner(async (t, quiet) => { await gate; if (quiet()) return null; throw new Error("slow network"); }, (l) => shown.push(l));
  const q = w2.run("t", w2.gen(), { quiet: true });
  const press = w2.run("t", w2.gen());
  release();
  await Promise.all([q, press]);
  assert.deepEqual(shown, ["워치 예약 실패: slow network"]);
});

test("watchRunner: null (couldn't check: offline, 5xx) leaves the line and its kind alone", async () => {
  const shown = [];
  const answers = [{ line: "워치 운동을 받지 못했습니다(404).", transient: true }, null, ""];
  const w = watchRunner(async () => answers.shift(), (l) => shown.push(l));
  await w.run("t", w.gen());
  await w.run("t", w.gen(), { quiet: true }); // offline: the failure line stays...
  await w.run("t", w.gen(), { quiet: true }); // ...and a later successful nothing-to-do still clears it
  assert.deepEqual(shown, ["워치 운동을 받지 못했습니다(404).", ""]);
});

test("watchRunner: a transient failure line (401, 4xx, unsupported, exception) is cleared by a quiet check that finds nothing; a result line is not", async () => {
  const shown = [];
  const answers = [{ line: "워치 운동을 받지 못했습니다: 토큰이 맞지 않습니다.", transient: true }, "", "1개는 예약하지 못했습니다: ios_too_old", ""];
  const w = watchRunner(async () => answers.shift(), (l) => shown.push(l));
  await w.run("t", w.gen());
  await w.run("t", w.gen(), { quiet: true });
  await w.run("t", w.gen());
  await w.run("t", w.gen(), { quiet: true });
  assert.deepEqual(shown, ["워치 운동을 받지 못했습니다: 토큰이 맞지 않습니다.", "", "1개는 예약하지 못했습니다: ios_too_old"]);
});

test("watchRunner: a thrown error is a transient failure too", async () => {
  const shown = [];
  let n = 0;
  const w = watchRunner(async () => { n += 1; if (n === 1) throw new Error("boom"); return ""; }, (l) => shown.push(l));
  await w.run("t", w.gen());
  await w.run("t", w.gen(), { quiet: true });
  assert.deepEqual(shown, ["워치 예약 실패: boom", ""]);
});

test("watchRunner: a quiet re-check that meets a run in flight checks again after it (a workout sent meanwhile)", async () => {
  let n = 0, release;
  const gate = new Promise((r) => { release = r; });
  const w = watchRunner(async () => { n += 1; if (n === 1) await gate; return ""; }, () => {});
  const first = w.run("t", w.gen(), { quiet: true });
  const again = w.run("t", w.gen(), { quiet: true });
  release();
  await Promise.all([first, again]);
  assert.equal(n, 2);
});

test("watchRunner: a press (not quiet) that couldn't check says so instead of leaving an old line standing as its result", async () => {
  const shown = [];
  const answers = [{ line: "워치 운동을 받지 못했습니다(404).", transient: true }, null];
  const w = watchRunner(async () => answers.shift(), (l) => shown.push(l));
  await w.run("t", w.gen());
  await w.run("t", w.gen()); // the server answered 503: null
  assert.equal(shown.length, 2);
  assert.match(shown[1], /확인하지 못했습니다/);
});

test("watchRunner: a press arriving while a quiet check is queued behind a run joins that queued check and turns its quiet off", async () => {
  let n = 0, release;
  const gate = new Promise((r) => { release = r; });
  const quietSeen = [];
  const w = watchRunner(async (t, quiet) => { n += 1; if (n === 1) await gate; quietSeen.push(quiet()); return ""; }, () => {});
  const first = w.run("t", w.gen()); // a press in flight
  const again = w.run("t", w.gen(), { quiet: true }); // queued behind it
  const press2 = w.run("t", w.gen()); // joins the in-flight run, not the queue
  release();
  await Promise.all([first, again, press2]);
  assert.equal(n, 2);
  // the queued check was made by the quiet re-check; a press that arrives while only a quiet run is in flight un-quiets it
  let n2 = 0, release2;
  const gate2 = new Promise((r) => { release2 = r; });
  const seen2 = [];
  const w2 = watchRunner(async (t, quiet) => { n2 += 1; if (n2 === 1) await gate2; seen2.push(quiet()); return ""; }, () => {});
  const q1 = w2.run("t", w2.gen(), { quiet: true }); // quiet in flight
  const q2 = w2.run("t", w2.gen(), { quiet: true }); // quiet queued
  const press = w2.run("t", w2.gen()); // joins the in-flight run
  const press3 = w2.run("t", w2.gen(), {}); // still the in-flight run
  release2();
  await Promise.all([q1, q2, press, press3]);
  assert.deepEqual(seen2, [false, true]); // in-flight turned off by the press; the queued one stays quiet
});
